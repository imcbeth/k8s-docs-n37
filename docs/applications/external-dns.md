---
title: "External-DNS"
description: "Automatic DNS record management for Kubernetes with dual provider support"
---

# External-DNS

External-DNS automatically synchronizes Kubernetes Ingress and Service resources with DNS providers, eliminating manual DNS record management.

## Overview

- **Namespace:** `external-dns`
- **Image:** `registry.k8s.n37.ca/external-dns/external-dns:v0.24.0` (via Zot proxy)
- **Deployment:** Managed by ArgoCD (dual deployments)
- **Sync Wave:** `-10` (deploys with cert-manager)

## Purpose

External-DNS provides automatic DNS management by:

- Creating DNS records for new Ingress resources
- Creating DNS records for LoadBalancer Services
- Updating DNS when resources change
- Removing DNS records when resources are deleted (with policy controls)
- Supporting split-horizon DNS (public + internal)

## Dual Provider Architecture

This deployment runs **two separate external-dns instances** for split-horizon DNS:

### 1. Cloudflare Provider (Public DNS)

**Purpose:** Manages public DNS records for external access

- **Target:** Cloudflare DNS for `k8s.n37.ca` zone
- **Authentication:** Reuses cert-manager Cloudflare API token
- **Deployment:** `external-dns-cloudflare`
- **ServiceAccount:** `external-dns-cloudflare`

**Configuration:**

```yaml
provider: cloudflare
domainFilters:
  - n37.ca          # Matches k8s.n37.ca subzone
  - lifeonabike.ca
cloudflare-proxied: false  # Direct to MetalLB IPs
```

### 2. UniFi Webhook Provider (Internal DNS)

**Purpose:** Manages internal DNS records for local network access

- **Target:** UniFi UDR7 controller at 10.0.1.1
- **Protocol:** UniFi API via webhook provider
- **Authentication:** UniFi API key
- **Webhook:** `kashalls/external-dns-unifi-webhook` v0.9.0 (via Zot proxy)
- **Deployment:** `external-dns-unifi`
- **ServiceAccount:** `external-dns-unifi`

**Why Webhook Instead of RFC2136:**
UniFi OS does not support RFC2136 TSIG configuration, making dynamic DNS updates via RFC2136 impossible. The webhook provider uses the UniFi API directly to create and manage DNS records.

**Architecture:**

```
External-DNS → Webhook Provider → UniFi API → DNS Records
               (registry.k8s.n37.ca/kashalls/external-dns-unifi-webhook:v0.8.2)
```

**Configuration:**

```yaml
provider: webhook
webhook-provider-url: http://external-dns-unifi-webhook:8888
domainFilters:
  - k8s.n37.ca
  - lifeonabike.ca
```

**Supported Record Types:**

- A (IPv4)
- AAAA (IPv6)
- CNAME (canonical name)
- TXT (ownership tracking)

**Requirements:**

- UniFi OS ≥ 4.3.9
- UniFi Network ≥ 9.4.19
- UniFi API key with DNS management permissions

## How It Works

### Watched Resources

External-DNS monitors these Kubernetes resources:

**1. Gateway API HTTPRoutes** (`external-dns-unifi` only, `--source=gateway-httproute`): every LAN host on the [LAN gateway](./lan-gateway.md). The record points at the parent Gateway's address (10.0.10.11). See [Example 1](#example-1-httproute-on-the-lan-gateway).

Both instances also watch Ingress resources, but the cluster has none since 2026-11-15.

**2. LoadBalancer Services:**

```yaml
apiVersion: v1
kind: Service
metadata:
  name: my-service
  annotations:
    external-dns.alpha.kubernetes.io/hostname: service.k8s.n37.ca
spec:
  type: LoadBalancer  # Gets MetalLB IP
  selector:
    app: my-app
  ports:
  - port: 80
```

### DNS Record Creation Flow

1. **Resource Created:** User creates an HTTPRoute or LoadBalancer Service
2. **Detection:** External-DNS watches API server and detects new resource
3. **Record Creation:**
   - **UniFi:** Creates `myapp.k8s.n37.ca` → MetalLB IP (internal DNS)
   - **Cloudflare:** Nothing for LAN addresses: `--exclude-target-net=10.0.0.0/8` keeps RFC1918 targets out of public DNS (see below)
4. **Ownership Tracking:** TXT record created: `external-dns-myapp.k8s.n37.ca`
5. **Split-Horizon DNS:**
   - Internal clients → UniFi DNS → MetalLB IP
   - External clients → NXDOMAIN for `*.k8s.n37.ca` (LAN-only)

## Configuration

### DNS Policy

**Mode:** `upsert-only` (safe mode)

- ✅ **Creates** new DNS records
- ✅ **Updates** existing DNS records
- ❌ **Does NOT delete** DNS records automatically

This prevents accidental deletion of manually-created records.

:::warning `upsert-only` also hides failures
The same property that makes this mode safe makes a misconfiguration silent. If external-dns
stops recognising a source — a changed annotation prefix, a bad `--domain-filter` — it
computes an empty desired set and, because it never deletes, simply does nothing. DNS keeps
resolving from the records already published, so the symptom is not an outage but a hostname
that silently never gets created, discovered weeks later.

A healthy run logs `All records are already up to date`. So does a run that can no longer see
any of your resources. The two are indistinguishable from the log line alone — check that the
source count is non-zero, not just that the reconcile succeeded.
:::

### The annotation prefix is pinned on purpose

Both deployments carry an explicit flag:

```yaml
- --annotation-prefix=external-dns.alpha.kubernetes.io/
```

**Do not remove this.** external-dns **v0.22.0 changed the default prefix** from
`external-dns.alpha.kubernetes.io/` to `external-dns.kubernetes.io/` **with no fallback**.
Every external-dns annotation in this cluster still uses the `alpha` form — 18 of them across
9 Ingresses as of 2026-10-24 — so taking the new default makes external-dns blind to all of
them.

Combined with `upsert-only` (above), that failure is completely silent: nothing is deleted,
every existing record keeps resolving, both deployments stay `Healthy`, ArgoCD stays `Synced`,
and no alert fires. The automation has simply stopped.

This was caught during the v0.21.0 → v0.24.0 upgrade, before merging, by auditing which
prefix was actually in use:

```bash
kubectl get ingress,service -A -o json | python3 -c "
import json,sys
old=new=0
for o in json.load(sys.stdin)['items']:
    for k in (o['metadata'].get('annotations') or {}):
        if k.startswith('external-dns.alpha.kubernetes.io/'): old+=1
        elif k.startswith('external-dns.kubernetes.io/'):      new+=1
print('alpha prefix:', old, ' new prefix:', new)"
```

Migrating the annotations to the new prefix is worth doing eventually, but it has to be **one
deliberate cutover** — annotations and the flag changed together — rather than a side effect
of a version bump.

### Domain Filtering

**Domain:** `k8s.n37.ca`

Only resources with hostnames under `k8s.n37.ca` are processed:

- ✅ `app.k8s.n37.ca` - Managed
- ✅ `*.k8s.n37.ca` - Managed
- ❌ `example.com` - Ignored
- ❌ `other.domain.com` - Ignored

### TXT Registry

External-DNS creates TXT records to track ownership:

**Purpose:**

- Prevents conflicts with manually-created records
- Enables safe multi-provider setups
- Tracks which external-dns instance owns each record

**Format:**

- DNS A record: `app.k8s.n37.ca → 10.0.10.50`
- TXT record: `external-dns-app.k8s.n37.ca → "heritage=external-dns,external-dns/owner=external-dns-cloudflare"`

### Sync Interval

**Interval:** 1 minute

External-DNS checks for changes every 60 seconds:

- Polls Kubernetes API for resource changes
- Compares current state with DNS provider state
- Creates/updates records as needed

## Deployment Configuration

### RBAC Permissions

**ClusterRole:** `external-dns`

Permissions (read-only):

```yaml
- services, endpoints, pods (get, watch, list)
- ingresses (get, watch, list)
- nodes (get, watch, list)
```

**No write permissions** to Kubernetes resources - only reads and updates DNS.

### Resource Limits

**Per Deployment:**

```yaml
resources:
  requests:
    cpu: 50m
    memory: 64Mi
  limits:
    cpu: 100m
    memory: 128Mi
```

**Total:** ~100m CPU, ~128Mi memory for both deployments

Minimal resource usage appropriate for Raspberry Pi cluster.

### Security Context

```yaml
securityContext:
  runAsNonRoot: true
  runAsUser: 65534
  readOnlyRootFilesystem: true
  capabilities:
    drop: [ALL]
```

Runs with minimal privileges and no root access.

## Secrets Management

Both secrets are managed via **SealedSecrets** for GitOps compatibility. See [Secrets Management](../security/secrets-management.md) for details.

### Cloudflare Secret

**SealedSecret:** `manifests/base/external-dns/cloudflare-sealed.yaml`
**Decrypted Secret:** `cloudflare-api-token` in `external-dns` namespace

```bash
# View decrypted secret
kubectl get secret cloudflare-api-token -n external-dns -o yaml

# Check SealedSecret status
kubectl get sealedsecret cloudflare-api-token -n external-dns
```

**Required Permissions:** DNS:Edit for `k8s.n37.ca` zone

### UniFi Webhook Secret

**SealedSecret:** `manifests/base/external-dns/unifi-sealed.yaml`
**Decrypted Secret:** `unifi-credentials` in `external-dns` namespace

**Contains:**

- `UNIFI_HOST`: UniFi controller URL (e.g., `https://10.0.1.1`)
- `UNIFI_API_KEY`: UniFi API key with DNS permissions
- `UNIFI_SITE_NAME`: UniFi site name (default)
- `UNIFI_TLS_INSECURE`: TLS verification setting

```bash
# View decrypted secret
kubectl get secret unifi-credentials -n external-dns -o yaml

# Check SealedSecret status
kubectl get sealedsecret unifi-credentials -n external-dns
```

## UniFi Webhook Setup

### Prerequisites

- UniFi OS ≥ 4.3.9
- UniFi Network ≥ 9.4.19
- UniFi UDR7 (or compatible controller) at 10.0.1.1
- Access to UniFi Console

### Configuration Steps

**1. Generate UniFi API Key:**

Log into UniFi Console at `https://10.0.1.1`:

- Navigate to: **Settings → System → Advanced → API Access** (path may vary slightly by UniFi OS version)
- Click **Create API Key**
- **Name:** `external-dns-k8s`
- **Permissions:** Select the **Network** application with **Read/Write** access (required to create, update, and delete DNS records). Do not grant access to other applications unless explicitly needed.
- **Copy the API key** and securely store it immediately — it will only be displayed once and cannot be retrieved later. If you lose it, you must generate a new API key.

**2. Update Kubernetes Secret:**

Create or update the UniFi credentials SealedSecret:

```bash
# 1. Create a temporary secret YAML (DO NOT commit this)
cat > /tmp/unifi-secret.yaml <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: unifi-credentials
  namespace: external-dns
type: Opaque
stringData:
  UNIFI_HOST: "https://10.0.1.1"
  UNIFI_API_KEY: "YOUR_ACTUAL_API_KEY_HERE"
  UNIFI_SITE_NAME: "default"
  UNIFI_TLS_INSECURE: "true"
EOF

# 2. Seal the secret using kubeseal
kubeseal --cert <(kubectl get secret -n kube-system \
  -l sealedsecrets.bitnami.com/sealed-secrets-key=active \
  -o jsonpath='{.items[0].data.tls\.crt}' | base64 -d) \
  --format yaml < /tmp/unifi-secret.yaml > manifests/base/external-dns/unifi-sealed.yaml

# 3. Delete the temporary unencrypted secret
rm /tmp/unifi-secret.yaml

# 4. Commit and push the SealedSecret
git add manifests/base/external-dns/unifi-sealed.yaml
git commit -m "feat: Update UniFi credentials SealedSecret"
git push
```

**Configuration values:**

- `UNIFI_HOST`: Your UniFi controller URL (e.g., `https://10.0.1.1`)
- `UNIFI_API_KEY`: Long alphanumeric API key from UniFi Console
- `UNIFI_SITE_NAME`: Usually "default", check your UniFi Console URL
- `UNIFI_TLS_INSECURE`: Set to "true" for self-signed certs, "false" for trusted certs

**3. Deploy via ArgoCD:**

ArgoCD will automatically sync the deployment. To manually sync:

```bash
# Sync external-dns application
argocd app sync external-dns

# Or use kubectl
kubectl apply -k manifests/base/external-dns/
```

**4. Verify Deployment:**

```bash
# Check webhook provider
kubectl get deployment -n external-dns external-dns-unifi-webhook

# Check external-dns deployment
kubectl get deployment -n external-dns external-dns-unifi

# View webhook logs
kubectl logs -n external-dns deployment/external-dns-unifi-webhook

# View external-dns logs
kubectl logs -n external-dns deployment/external-dns-unifi
```

### Webhook Architecture Details

The UniFi webhook provider consists of two components:

1. **Webhook Provider** (`external-dns-unifi-webhook`)
   - Runs `ghcr.io/lexfrei/external-dns-unifios-webhook`
   - Exposes HTTP API on port 8080
   - Health checks on port 8888
   - Prometheus metrics on `/metrics`

2. **External-DNS** (`external-dns-unifi`)
   - Connects to webhook via `http://external-dns-unifi-webhook:8080`
   - Watches Kubernetes Ingress and Service resources
   - Sends DNS record changes to webhook

For complete setup documentation, see the `manifests/base/external-dns/UNIFI-WEBHOOK-SETUP.md` document in your homelab Kubernetes manifests repository.

## Monitoring

### Check Deployment Status

```bash
# Check both deployments
kubectl get deployments -n external-dns

# Check pods
kubectl get pods -n external-dns
```

### View Logs

**Cloudflare Provider:**

```bash
kubectl logs -n external-dns deployment/external-dns-cloudflare -f
```

**UniFi Webhook Provider:**

```bash
# External-DNS logs
kubectl logs -n external-dns deployment/external-dns-unifi -f

# Webhook provider logs
kubectl logs -n external-dns deployment/external-dns-unifi-webhook -f
```

### Verify DNS Records

**Check managed resources:**

```bash
# List ingresses
kubectl get ingress -A

# List LoadBalancer services
kubectl get svc -A --field-selector spec.type=LoadBalancer
```

**Test DNS resolution:**

```bash
# External (Cloudflare)
dig myapp.k8s.n37.ca

# Internal (UniFi)
dig @10.0.1.1 myapp.k8s.n37.ca

# Check TXT ownership record
dig TXT external-dns-myapp.k8s.n37.ca
```

## Usage Examples

### Example 1: HTTPRoute on the LAN Gateway

Since 2026-11-15 the cluster has no Ingress objects; LAN hosts are `HTTPRoute`s on the [LAN gateway](./lan-gateway.md). `external-dns-unifi` runs with `--source=gateway-httproute`, so a route's hostname gets a UniFi record pointing at the parent Gateway's address:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: grafana
  namespace: default
spec:
  parentRefs:
    - name: lan-gateway
      namespace: istio-system
      sectionName: https-grafana
  hostnames:
    - grafana.k8s.n37.ca
  rules:
    - backendRefs:
        - name: kube-prometheus-stack-grafana
          port: 80
```

**Result:**

- external-dns-unifi creates `grafana.k8s.n37.ca → 10.0.10.11` on the UDR
- No Cloudflare record: that instance does not watch routes, and `--exclude-target-net=10.0.0.0/8` would block it anyway
- The certificate is a separate `Certificate` object (see [cert-manager](./cert-manager.md#for-a-new-lan-gateway-host))

### Example 2: LoadBalancer with Custom Hostname

```yaml
apiVersion: v1
kind: Service
metadata:
  name: custom-service
  annotations:
    external-dns.alpha.kubernetes.io/hostname: custom.k8s.n37.ca
    external-dns.alpha.kubernetes.io/ttl: "300"
spec:
  type: LoadBalancer
  selector:
    app: custom-app
  ports:
  - port: 8080
    targetPort: 8080
```

**Result:**

- MetalLB assigns IP from pool
- External-DNS creates `custom.k8s.n37.ca` pointing to MetalLB IP
- Custom TTL of 300 seconds

### Example 3: Multiple Hostnames

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: multi-host-app
  annotations:
    external-dns.alpha.kubernetes.io/hostname: app.k8s.n37.ca,www.k8s.n37.ca
spec:
  rules:
  - host: app.k8s.n37.ca
    # ...
  - host: www.k8s.n37.ca
    # ...
```

**Result:**

- Both `app.k8s.n37.ca` and `www.k8s.n37.ca` DNS records created

## Troubleshooting

### Cloudflare Records Not Created

**Symptoms:**

- Ingress created but no Cloudflare DNS record
- external-dns-cloudflare logs show errors

**Diagnosis:**

```bash
kubectl logs -n external-dns deployment/external-dns-cloudflare
```

**Common Causes:**

1. **Invalid API token**

   ```bash
   kubectl get secret cloudflare-api-token -n external-dns -o yaml
   ```

2. **Insufficient API token permissions**
   - Verify token has DNS:Edit for `k8s.n37.ca`
3. **Domain filter mismatch**
   - Ensure hostname is under `k8s.n37.ca`

### UniFi Records Not Created

**Symptoms:**

- Cloudflare works but UniFi DNS not updated
- Webhook deployment logs show connection/authentication errors

**Diagnosis:**

```bash
# Check external-dns logs
kubectl logs -n external-dns deployment/external-dns-unifi

# Check webhook provider logs
kubectl logs -n external-dns deployment/external-dns-unifi-webhook
```

**Common Causes:**

1. **Invalid UniFi API key**
   - Verify API key has DNS management permissions
   - Check key hasn't expired or been revoked

   ```bash
   # Check SealedSecret status
   kubectl get sealedsecret unifi-credentials -n external-dns
   kubectl describe sealedsecret unifi-credentials -n external-dns

   # Inspect the decrypted secret
   kubectl get secret unifi-credentials -n external-dns -o yaml
   ```

2. **Webhook provider cannot reach UniFi controller**
   - Test connectivity from cluster:

   ```bash
   kubectl run -it --rm debug --image=curlimages/curl --restart=Never -- \
     curl -k https://10.0.1.1
   ```

3. **TLS certificate issues**
   - For self-signed certs, ensure `UNIFI_TLS_INSECURE: "true"`

4. **Incorrect site name**
   - Verify `UNIFI_SITE_NAME` matches your UniFi site (usually "default")

5. **Webhook service not reachable**
   - Ensure webhook service is running:

   ```bash
   kubectl get svc -n external-dns external-dns-unifi-webhook
   kubectl get endpoints -n external-dns external-dns-unifi-webhook
   ```

### DNS Records Not Updating

**Symptoms:**

- DNS record exists but points to old IP
- Changes not reflected after sync interval

**Solutions:**

1. **Force sync:**

   ```bash
   kubectl rollout restart deployment/external-dns-cloudflare -n external-dns
   kubectl rollout restart deployment/external-dns-unifi -n external-dns
   ```

2. **Check TXT ownership:**

   ```bash
   dig TXT external-dns-myapp.k8s.n37.ca
   ```

   - If owned by different instance, may not update

3. **Verify resource hostname:**

   ```bash
   kubectl get ingress myapp -o yaml | grep host
   ```

### Split-Brain DNS Issues

**Symptoms:**

- External clients can't reach service
- Internal clients work fine (or vice versa)

**Diagnosis:**

```bash
# Test external DNS (Cloudflare)
dig @1.1.1.1 myapp.k8s.n37.ca

# Test internal DNS (UniFi)
dig @10.0.1.1 myapp.k8s.n37.ca
```

**Solutions:**

- Verify both providers are running
- Check logs for both deployments
- Ensure both point to same MetalLB IP

### Useful Diagnostic Commands

**Check Overall Status:**

```bash
# View all external-dns resources
kubectl get all -n external-dns

# Check ArgoCD app health
argocd app get external-dns --grpc-web

# View all pods with details
kubectl get pods -n external-dns -o wide
```

**Check Logs:**

```bash
# Cloudflare external-dns logs (last 50 lines)
kubectl logs -n external-dns deployment/external-dns-cloudflare --tail=50

# UniFi external-dns logs (last 50 lines)
kubectl logs -n external-dns deployment/external-dns-unifi --tail=50

# UniFi webhook provider logs
kubectl logs -n external-dns deployment/external-dns-unifi-webhook --tail=50

# Follow logs in real-time
kubectl logs -n external-dns deployment/external-dns-unifi -f
```

**Verify Ingress Annotations:**

```bash
# Check all ingresses with external-dns annotations
kubectl get ingress -A -o jsonpath='{range .items[*]}{.metadata.namespace}{"\t"}{.metadata.name}{"\t"}{.metadata.annotations.external-dns\.alpha\.kubernetes\.io/hostname}{"\n"}{end}'

# View specific ingress annotations
kubectl get ingress argocd-ingress -n argocd -o yaml | grep -A 5 annotations
```

**Test DNS Resolution:**

```bash
# Test Cloudflare DNS (public)
dig @1.1.1.1 argocd.k8s.n37.ca
dig @1.1.1.1 grafana.k8s.n37.ca
dig @1.1.1.1 localstack.k8s.n37.ca

# Test UniFi DNS (internal)
dig @10.0.1.1 argocd.k8s.n37.ca
dig @10.0.1.1 grafana.k8s.n37.ca
dig @10.0.1.1 localstack.k8s.n37.ca

# Check TXT ownership records
dig @1.1.1.1 TXT external-dns-argocd.k8s.n37.ca
dig @10.0.1.1 TXT external-dns-argocd.k8s.n37.ca
```

**Verify Webhook Connectivity:**

```bash
# Test webhook health endpoint
kubectl exec -n external-dns deployment/external-dns-unifi-webhook -- \
  wget -qO- http://localhost:8080/healthz

# Test webhook API endpoint (from external-dns pod)
kubectl exec -n external-dns deployment/external-dns-unifi -- \
  wget -qO- http://external-dns-unifi-webhook:8888/

# Check webhook service endpoints
kubectl get endpoints -n external-dns external-dns-unifi-webhook
```

**Force Sync:**

```bash
# Restart deployments to trigger immediate sync
kubectl rollout restart deployment/external-dns-cloudflare -n external-dns
kubectl rollout restart deployment/external-dns-unifi -n external-dns

# Watch pod status during restart
kubectl get pods -n external-dns -w
```

**Check Secrets:**

```bash
# Verify Cloudflare secret exists
kubectl get secret cloudflare-api-token -n external-dns

# Verify UniFi secret exists
kubectl get secret unifi-credentials -n external-dns

# View secret keys (not values)
kubectl get secret unifi-credentials -n external-dns -o jsonpath='{.data}' | jq 'keys'
```

**Monitor External-DNS Activity:**

```bash
# Watch for DNS changes in logs
kubectl logs -n external-dns deployment/external-dns-unifi -f | grep -i "create\|update\|delete"

# Check sync cycle timing
kubectl logs -n external-dns deployment/external-dns-cloudflare | grep "All records are already up to date"
```

## Gateway Outage Tolerance

The UniFi instance depends on a webhook that talks to the UDR's controller API. When the
gateway is sick, how external-dns reacts depends on **which kind of failure** it sees — and
only one of the two is survivable.

| Webhook behaviour | external-dns result |
|---|---|
| Answers with a non-2xx status | `SoftError` — counted, tolerated, retried next interval |
| Does not answer within the read timeout | Hard error → `log.Fatal` → pod exits |

There is no flag to make a hard error non-fatal (verified against `--help` on v0.21.0). The
only lever is making sure the webhook's reply arrives **inside** the timeout window.

### Why the default was too small

During the 2026-09-12 UDR outage, `external-dns-unifi` restarted **54 times in about two
hours** while `unpoller` — hitting the same dead API — retried and recovered without exiting.

That asymmetry does not always hold. On 2026-10-13 both restarted: `external-dns-unifi` and
`unipoller` together accounted for **55 restarts in a single day**, and zero on the days
either side.

At the 5s default, the webhook was still waiting on the gateway when external-dns gave up,
so the gateway's eventual `502` (which *would* have been tolerated as a soft error) never
arrived. The pod exited instead.

The soft path demonstrably works. From the same logs, on cycles where the 502 returned fast
enough:

```text
level=error msg="Failed to do run once: soft error
  failed to get records with code 500 (consecutive soft errors: 3)"
level=info  msg="All records are already up to date"
level=info  msg="Reconciliation succeeded after 3 consecutive soft errors"
```

### Paired restarts are a gateway signal, not an app fault

:::tip Operator knowledge, recorded 2026-10-16
When **`external-dns-unifi` and `unipoller` restart in the same window**, the UniFi gateway
has stopped answering API/polling requests — typically because it is under load.

**Internet traffic keeps flowing throughout**, so the network looks healthy from a user's
seat. What breaks is metrics collection and DNS record reconciliation. Read paired restarts
as a gateway-health indicator rather than chasing two separate application bugs.
:::

The diagnostic question is whether the restarts are **clustered**:

```bash
# Clustered in one day = one gateway event, recovered.
# Spread across every day = something else, worth investigating.
python3 scripts/cluster-restarts.py --since 7d
```

2026-10-13 produced 55 restarts in one day and zero on the surrounding days — one event,
correct self-healing. The restart itself is the retry: external-dns treats the webhook
timeout as fatal and exits, and Kubernetes backs off and retries until the gateway answers.

Note the restart **counter** is cumulative over pod lifetime, so a large number
(`external-dns-unifi` sat at 253 on 2026-10-16) says nothing about current health. Only the
per-day rate does.

### Current configuration

```yaml
- --webhook-provider-read-timeout=60s   # default 5s
- --webhook-provider-write-timeout=60s  # default 10s
```

This is a reconciler on `--interval=1m`, so blocking a full minute on a sick gateway costs
nothing. A gateway that hangs past 60s still exits — deliberately, since that is a real
failure worth surfacing.

:::warning The retry knobs are not available in this webhook version
`UNIFI_RETRY_ATTEMPTS`, `UNIFI_RETRY_INITIAL_DELAY` and `UNIFI_RETRY_MAX_DELAY` appear in
the webhook project's `main` branch documentation but **do not exist in v0.8.2**, which is
what is deployed. Setting them would be silently inert. Verify against the deployed tag, not
the project README.
:::

:::warning Two environment variables are being ignored
`unifi-credentials` supplies `UNIFI_SITE_NAME` and `UNIFI_TLS_INSECURE`, but v0.8.2 reads
`UNIFI_SITE` and `UNIFI_SKIP_TLS_VERIFY`. Both supplied values are ignored; the webhook
falls back to defaults that happen to match the intent (`default`, and skip-TLS `true`), so
it works **by coincidence**. Renaming a site to anything non-default would silently query the
wrong one. Fixing it requires re-sealing the SealedSecret.
:::

## Public DNS Hygiene

The Cloudflare instance previously published **RFC1918 addresses to public DNS** — every
`k8s.n37.ca` Ingress hostname resolved publicly to `10.0.10.10`.

Fixed with `--exclude-target-net=10.0.0.0/8` on the Cloudflare deployment, which stops new
private targets being published. Because the policy is `upsert-only`, records already
published had to be removed by hand; that cleanup completed 2026-09-12 and the zone now
contains **no A records at all** (only CNAME, MX and TXT).

:::tip Verify deletions against the zone API, not a resolver
Immediately after deleting a record, DoH may still return the old answer — that is resolver
cache at the record's TTL, not a failed deletion, and it reads exactly like one. Querying a
name *just before* deleting it guarantees the stale answer by repopulating the cache. Confirm
against the Cloudflare API; treat DoH as a propagation check afterwards.

Note also that `dig @1.1.1.1` does not leave this network — the UDR intercepts outbound DNS,
so an unroutable address like `dig @192.0.2.1` still answers. Use
`https://cloudflare-dns.com/dns-query` with a known-public control.
:::

## Upgrade Notes (v0.22 – v0.24)

Items checked against this cluster's configuration when moving v0.21.0 → v0.24.0:

| Upstream change | Applies here? |
|---|---|
| Default annotation prefix changed, no fallback (v0.22.0) | **Yes** — mitigated by pinning the flag (above) |
| `--policy` no longer has a default (v0.22.0) | No — already set explicitly on both deployments |
| CRD registry stores records independently of source namespace (v0.23.0) | No — we use `--registry=txt`, not `crd` |
| In-tree Akamai / Plural / Transip providers removed (v0.22.0) | No — not used |
| Gateway API `TLSRoute`/`TCPRoute` moved to v1 | No — sources are `ingress`, `service`, `crd` |
| `DNSEndpoint` / `DNSRecord` CRDs gain admission validation (v0.24.0) | **Partly** — one `DNSEndpoint` exists (`external-dns/internal-infrastructure`); re-apply the CRD and re-verify that object |

## Performance Considerations

### Sync Efficiency

**1-minute sync interval** balances:

- ✅ Timely DNS updates for new resources
- ✅ Low API call volume
- ✅ Minimal resource usage

**For faster updates:** Reduce interval to 30s (increases API calls)

### Resource Usage

**Typical Usage:**

- CPU: 20-30m per deployment
- Memory: 40-50Mi per deployment
- Network: Minimal (API polls + DNS updates)

**Scaling:**

- Single replica per deployment is sufficient
- External-DNS is not compute-intensive

## Security Best Practices

### API Token Security

**Cloudflare:**

- Use scoped API tokens (not Global API Key)
- Limit to DNS:Edit for specific zone
- Rotate tokens periodically
- Store as SealedSecrets (encrypted in Git, decrypted at runtime)

**UniFi Webhook:**

- Use dedicated API key with minimal permissions (DNS management only)
- Ensure only DNS-related permissions are enabled when creating the API key in the UniFi Console
- Select the **Network** application with **Read/Write** access (required to create, update, and delete DNS records)
- Do not grant access to other applications unless explicitly needed
- Store API key as SealedSecret (encrypted in Git)
- Rotate API keys periodically - create new SealedSecret with `kubeseal`
- Configure the UniFi controller with a trusted certificate/CA so TLS verification remains enabled (avoid `UNIFI_TLS_INSECURE: "true"`, especially in production)
- Monitor webhook logs for unauthorized access attempts

See [Secrets Management](../security/secrets-management.md) for details on managing SealedSecrets.

### Network Security

**Cloudflare:**

- HTTPS API calls to Cloudflare
- Token transmitted securely

**UniFi Webhook:**

- HTTP API calls to webhook provider (internal cluster communication)
- HTTPS API calls from webhook to UniFi controller (10.0.1.1:443)
- API key authentication for UniFi API access
- Consider firewall rules to restrict UniFi controller API access

## Related Documentation

- [ArgoCD Application Management](./argocd.md)
- [Monitoring Overview](../monitoring/overview.md)
- [SNMP Exporter](./snmp-exporter.md)

## References

- [External-DNS Documentation](https://kubernetes-sigs.github.io/external-dns/)
- [Cloudflare Provider Guide](https://kubernetes-sigs.github.io/external-dns/v0.15.0/tutorials/cloudflare/)
- [Webhook Provider Guide](https://kubernetes-sigs.github.io/external-dns/latest/docs/tutorials/webhook-provider/)
- [UniFi Webhook Provider (lexfrei)](https://github.com/lexfrei/external-dns-unifios-webhook)
- [Alternative UniFi Webhook (kashalls)](https://github.com/kashalls/external-dns-unifi-webhook)
- [Official Ubiquiti Developer Resources](https://developer.ui.com) (official APIs, SDKs, and developer documentation)
- [UniFi API reference](https://ubntwiki.com/products/software/unifi-controller/api) (community-maintained, unofficial, may be outdated; use as a supplemental resource)

---

**Last Updated:** 2026-12-19
