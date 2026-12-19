---
title: "cert-manager"
description: "Automated TLS certificate management with Let's Encrypt"
---

# cert-manager - TLS Certificate Management

## Overview

cert-manager is a Kubernetes controller that automates the management and issuance of TLS certificates from various sources, including Let's Encrypt. It ensures certificates are valid and up-to-date, automatically renewing them before expiry.

### Key Features

- **Automated Certificate Issuance:** Automatically requests and installs TLS certificates
- **Multiple Issuers:** Supports Let's Encrypt, private CA, and other ACME providers
- **DNS-01 Challenge:** Uses Cloudflare DNS for wildcard certificate support
- **Auto-Renewal:** Certificates automatically renewed 60 days before expiry
- **Kubernetes Native:** Managed via Custom Resource Definitions (CRDs)

---

## Deployment Details

### ArgoCD Application

- **Name:** cert-manager
- **Namespace:** cert-manager
- **Project:** infrastructure
- **Sync Wave:** -10
- **Helm Chart:** jetstack/cert-manager v1.22.0 (as of 2026-12-19, via Renovate PR #1334)
- **Auto-Sync:** Enabled (prune, selfHeal)

### Resources

```yaml
# Controller resources
resources:
  requests:
    cpu: 10m
    memory: 128Mi
  limits:
    cpu: 100m
    memory: 256Mi

# Webhook resources
webhook:
  resources:
    requests:
      cpu: 10m
      memory: 128Mi
    limits:
      cpu: 50m
      memory: 128Mi

# CA Injector resources
cainjector:
  resources:
    requests:
      cpu: 10m
      memory: 128Mi
    limits:
      cpu: 100m
      memory: 256Mi
```

:::info Resource Limits Updated (2026-02-14)
Resource limits were added to all cert-manager components (PR #451) to comply with Gatekeeper's `require-resource-limits` policy after removing cert-manager from the Gatekeeper exclusion list.
:::

**Total Resource Usage:**

- CPU Requests: 30m (0.15% of 20 cores)
- Memory Requests: 384Mi

---

## Configuration

### ClusterIssuers

Two ClusterIssuers are configured for Let's Encrypt:

#### 1. Production Issuer

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: lets-encrypt-k8s-n37-ca-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: imcbeth1980@gmail.com
    privateKeySecretRef:
      name: lets-encrypt-k8s-n37-ca-key-prod
    solvers:
    - dns01:
        cloudflare:
          email: imcbeth1980@gmail.com
          apiTokenSecretRef:
            name: cloudflare-api-token-secret
            key: api-token
```

**When to use:** Production ingresses with public-facing domains

#### 2. Staging Issuer

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: lets-encrypt-k8s-n37-ca-staging
spec:
  acme:
    server: https://acme-staging-v02.api.letsencrypt.org/directory
    email: imcbeth1980@gmail.com
    privateKeySecretRef:
      name: lets-encrypt-k8s-n37-ca-key-staging
    solvers:
    - dns01:
        cloudflare:
          email: imcbeth1980@gmail.com
          apiTokenSecretRef:
            name: cloudflare-api-token-secret
            key: api-token
```

**When to use:** Testing certificate issuance without rate limits

---

## DNS-01 Challenge with Cloudflare

### Why DNS-01?

- **Wildcard Certificates:** Supports `*.k8s.n37.ca` certificates
- **Internal Services:** Works for services not publicly accessible
- **Firewall Friendly:** No need to expose port 80 publicly
- **Shared Secret:** Reuses Cloudflare API token from cert-manager configuration

### Cloudflare API Token

The API token is stored as a **SealedSecret** for GitOps compatibility:

- **SealedSecret:** `manifests/base/cert-manager/cloudflare-sealed.yaml`
- **Decrypted Secret:** `cloudflare-api-token-secret` in `cert-manager` namespace

```bash
# View decrypted secret (base64 encoded)
kubectl get secret cloudflare-api-token-secret -n cert-manager -o yaml

# View SealedSecret status
kubectl get sealedsecret cloudflare-api-token-secret -n cert-manager
```

**Permissions Required:**

- Zone: DNS: Edit
- Zone: Zone: Read

**Token Scope:** k8s.n37.ca zone only

See [Secrets Management](../security/secrets-management.md) for details on managing SealedSecrets.

---

## Certificate Management

### How Certificates Are Created

The cluster has no Ingress objects since 2026-11-15, so nothing uses the `cert-manager.io/cluster-issuer` annotation any more. Every host certificate is an explicit `Certificate` in `istio-system`, referenced by a listener on the [LAN gateway](./lan-gateway.md). See [For a New LAN Gateway Host](#for-a-new-lan-gateway-host).

### Currently Managed Certificates

| Certificate (istio-system) | Domains |
|----------------------------|---------|
| argocd-k8s-n37-ca-gw | argocd.k8s.n37.ca |
| falco-k8s-n37-ca-gw | falco.k8s.n37.ca |
| flink-k8s-n37-ca-gw | flink.k8s.n37.ca |
| grafana-k8s-n37-ca-gw | grafana.k8s.n37.ca |
| lifeonabike-ca-gw | `lifeonabike.ca`, `www.lifeonabike.ca` |
| localstack-k8s-n37-ca-gw | localstack.k8s.n37.ca |
| oauth-k8s-n37-ca-gw | oauth.k8s.n37.ca |
| registry-k8s-n37-ca-gw | registry.k8s.n37.ca |
| status-k8s-n37-ca-gw | status.k8s.n37.ca |
| workflows-k8s-n37-ca-gw | workflows.k8s.n37.ca |

Each secret is `<name>-tls`. Also present: `flink-operator/flink-operator-serving-cert` (the Flink operator's webhook, self-signed issuer). The old `lifeonabike/lifeonabike-ca-tls`, used only by the removed ingress-nginx Ingress, has since been deleted. 11 Certificates, all Ready (2026-12-19).

```bash
kubectl get certificate -A
```

### Certificate Lifecycle

1. **Ingress Created:** With cert-manager.io/cluster-issuer annotation
2. **Certificate Resource Created:** Automatically by cert-manager
3. **ACME Challenge:** DNS-01 challenge initiated with Cloudflare
4. **TXT Record Created:** `_acme-challenge.example.k8s.n37.ca`
5. **Verification:** Let's Encrypt verifies domain ownership
6. **Certificate Issued:** Stored as Kubernetes Secret
7. **Ingress Updated:** Uses the secret for TLS termination
8. **Auto-Renewal:** 60 days before expiry

### Certificate Renewal

- **Renewal Window:** 30 days before expiry
- **Process:** Fully automated, no intervention required
- **Monitoring:** Check certificate expiry in Grafana (future: Blackbox Exporter)

---

## Operations

### Verify cert-manager Status

```bash
# Check all cert-manager pods
kubectl get pods -n cert-manager

# Expected output:
# NAME                                       READY   STATUS
# cert-manager-xxxxxxxxxx-xxxxx              1/1     Running
# cert-manager-cainjector-xxxxxxxxxx-xxxxx   1/1     Running
# cert-manager-webhook-xxxxxxxxxx-xxxxx      1/1     Running
```

### Check ClusterIssuers

```bash
# List all ClusterIssuers
kubectl get clusterissuer

# Expected output:
# NAME                                READY   AGE
# lets-encrypt-k8s-n37-ca-prod        True    4d
# lets-encrypt-k8s-n37-ca-staging     True    4d

# Check issuer status
kubectl describe clusterissuer lets-encrypt-k8s-n37-ca-prod
```

### List All Certificates

```bash
# List certificates in all namespaces
kubectl get certificates -A

# Check specific certificate details
kubectl describe certificate grafana-k8s-n37-ca-gw -n istio-system
```

### View Certificate Details

```bash
# Get certificate information
kubectl get certificate grafana-k8s-n37-ca-gw -n istio-system -o yaml

# Check TLS secret
kubectl get secret grafana-k8s-n37-ca-gw-tls -n istio-system -o yaml

# Decode certificate
kubectl get secret grafana-k8s-n37-ca-gw-tls -n istio-system -o jsonpath='{.data.tls\.crt}' | base64 -d | openssl x509 -text -noout
```

### Manually Trigger Certificate Renewal

```bash
# Delete certificate to force renewal (it will be recreated)
kubectl delete certificate grafana-k8s-n37-ca-gw -n istio-system

# Or annotate certificate to force renewal
kubectl annotate certificate grafana-k8s-n37-ca-gw -n istio-system cert-manager.io/issue-temporary-certificate="true" --overwrite
```

---

## Troubleshooting

### Certificate Not Issuing

1. **Check Certificate Status:**

   ```bash
   kubectl describe certificate <cert-name> -n <namespace>
   ```

   Look for events describing the issue.

2. **Check CertificateRequest:**

   ```bash
   kubectl get certificaterequest -n <namespace>
   kubectl describe certificaterequest <request-name> -n <namespace>
   ```

3. **Check Challenge:**

   ```bash
   kubectl get challenge -n <namespace>
   kubectl describe challenge <challenge-name> -n <namespace>
   ```

4. **Check Order:**

   ```bash
   kubectl get order -n <namespace>
   kubectl describe order <order-name> -n <namespace>
   ```

### Common Issues

#### Issue: "Waiting for DNS propagation"

**Cause:** DNS TXT record not yet visible to Let's Encrypt servers

**Solution:**

- Wait 2-5 minutes for DNS propagation
- Check Cloudflare DNS records for `_acme-challenge` entries
- Verify Cloudflare API token has correct permissions

**Verify DNS:**

```bash
# Check DNS TXT record
dig _acme-challenge.grafana.k8s.n37.ca TXT +short
```

#### Issue: "Secret cloudflare-api-token-secret not found"

**Cause:** Cloudflare API token secret missing or SealedSecret not synced

**Solution:**

```bash
# Verify secret exists
kubectl get secret cloudflare-api-token-secret -n cert-manager

# Check SealedSecret status
kubectl get sealedsecret cloudflare-api-token-secret -n cert-manager
kubectl describe sealedsecret cloudflare-api-token-secret -n cert-manager

# If SealedSecret exists but secret doesn't, check Sealed Secrets controller logs
kubectl logs -n kube-system -l app.kubernetes.io/name=sealed-secrets
```

The secret is managed via SealedSecret (`manifests/base/cert-manager/cloudflare-sealed.yaml`) and should be automatically created by the Sealed Secrets controller.

#### Issue: "Rate limit exceeded"

**Cause:** Too many certificate requests to Let's Encrypt production

**Solution:**

- Use staging issuer for testing: `lets-encrypt-k8s-n37-ca-staging`
- Wait for rate limit reset (limits are per domain, per week)
- See: [Let's Encrypt Rate Limits](https://letsencrypt.org/docs/rate-limits/)

#### Issue: Certificate shows as "False" or "Unknown"

**Cause:** Various - check logs

**Solution:**

```bash
# Check cert-manager controller logs
kubectl logs -n cert-manager deployment/cert-manager -f

# Look for errors related to your certificate
kubectl logs -n cert-manager deployment/cert-manager | grep <cert-name>
```

---

## Monitoring

### Metrics

cert-manager exposes Prometheus metrics on port 9402:

```promql
# Certificate expiry time
certmanager_certificate_expiration_timestamp_seconds

# Certificate renewal success/failure
certmanager_certificate_renewal_count

# ACME client requests
certmanager_http_acme_client_request_count
```

### Alerts (Future)

Recommended alerts to configure:

- **Certificate Expiring Soon:** Alert if certificate expires in < 14 days
- **Certificate Renewal Failed:** Alert on renewal failures
- **ClusterIssuer Not Ready:** Alert if issuer status is not Ready

---

## Adding New Certificates

### For a New LAN Gateway Host

The cluster has no Ingress objects since 2026-11-15. Hosts on the [LAN gateway](./lan-gateway.md) use an explicit `Certificate` in `istio-system`, added to `manifests/base/istio-gateway/certificates.yaml`:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: myapp-k8s-n37-ca-gw
  namespace: istio-system
spec:
  secretName: myapp-k8s-n37-ca-gw-tls
  dnsNames:
    - myapp.k8s.n37.ca
  issuerRef:
    kind: ClusterIssuer
    name: lets-encrypt-k8s-n37-ca-prod
```

The host's listener in `gateway.yaml` references `myapp-k8s-n37-ca-gw-tls` under `tls.certificateRefs`. Issuance is DNS-01 through Cloudflare, so nothing has to reach the gateway from the internet.

**Process:**

1. Merge the Certificate and the listener
2. cert-manager creates the ACME order and a `_acme-challenge` TXT record
3. Let's Encrypt validates the TXT record
4. Certificate stored in the secret in `istio-system`
5. Envoy picks up the secret for the listener (no restart)

### For Testing (Use Staging)

Point the Certificate at the staging issuer:

```yaml
  issuerRef:
    kind: ClusterIssuer
    name: lets-encrypt-k8s-n37-ca-staging
```

---

## Integration with external-dns (Planned)

When external-dns is deployed, it will work alongside cert-manager:

- **external-dns:** Creates DNS A/CNAME records pointing to ingress
- **cert-manager:** Creates DNS TXT records for ACME challenges

Both use the same Cloudflare API token, no conflict.

---

## Best Practices

1. **Use Staging First:** Test new certificates with staging issuer
2. **Monitor Expiry:** Set up alerts for expiring certificates
3. **Secret Management:** Keep cloudflare-api-token-secret secure and backed up
4. **Rate Limits:** Be aware of Let's Encrypt rate limits
5. **Consistent Naming:** Use pattern: Certificate `<host>-k8s-n37-ca-gw`, secret `<host>-k8s-n37-ca-gw-tls`, in `istio-system`
6. **Namespace Isolation:** Certificates are namespace-scoped, plan accordingly

---

## Security Considerations

- **API Token Security:** Cloudflare token managed via SealedSecret (encrypted in Git, decrypted at runtime)
- **Least Privilege:** Token has minimal required permissions (DNS edit only)
- **Token Rotation:** When rotating, create new SealedSecret with `kubeseal`
- **ACME Account:** Private key stored securely in cert-manager namespace
- **Certificate Secrets:** Contain private keys, protect namespace access
- **GitOps Safe:** SealedSecrets can be safely committed to Git repository

---

## Backup and Disaster Recovery

### Critical Resources to Backup

1. **ClusterIssuers:**

   ```bash
   kubectl get clusterissuer -o yaml > clusterissuers-backup.yaml
   ```

2. **Cloudflare API Token Secret:**

   ```bash
   kubectl get secret cloudflare-api-token-secret -n cert-manager -o yaml > cloudflare-secret-backup.yaml
   ```

3. **ACME Account Keys:**

   ```bash
   kubectl get secret lets-encrypt-k8s-n37-ca-key-prod -n cert-manager -o yaml > acme-key-prod-backup.yaml
   kubectl get secret lets-encrypt-k8s-n37-ca-key-staging -n cert-manager -o yaml > acme-key-staging-backup.yaml
   ```

### Recovery Process

1. Restore cert-manager via ArgoCD (from Git repository)
2. Restore secrets: `kubectl apply -f <backup-file>.yaml`
3. Verify ClusterIssuers are Ready: `kubectl get clusterissuer`
4. Certificates will automatically regenerate from Ingresses

---

## Upgrade Procedure

cert-manager is managed by ArgoCD using Helm. To upgrade:

1. **Update Chart Version:** Edit `manifests/applications/cert-manager.yaml` in homelab repo
2. **Check Release Notes:** Review breaking changes at [cert-manager Releases](https://cert-manager.io/docs/releases/)
3. **Create PR:** Follow GitOps workflow
4. **ArgoCD Sync:** Automatic after merge
5. **Verify:** Check pods and certificate renewal

**Note:** Always test in staging environment first if available.

---

## Useful Commands Reference

```bash
# cert-manager status
kubectl get pods -n cert-manager
kubectl get clusterissuer

# Certificates
kubectl get certificates -A
kubectl describe certificate <name> -n <namespace>

# Certificate chain (request → order → challenge)
kubectl get certificaterequest -n <namespace>
kubectl get order -n <namespace>
kubectl get challenge -n <namespace>

# Logs
kubectl logs -n cert-manager deployment/cert-manager -f

# Force certificate renewal
kubectl delete certificate <name> -n <namespace>

# Check certificate expiry
kubectl get secret <cert-secret> -n <namespace> -o jsonpath='{.data.tls\.crt}' | base64 -d | openssl x509 -enddate -noout
```

---

## Resources

- **Official Documentation:** [cert-manager.io](https://cert-manager.io/docs/)
- **Let's Encrypt:** [letsencrypt.org](https://letsencrypt.org/)
- **Cloudflare API Tokens:** [Cloudflare API Tokens Guide](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
- **ACME Challenge Types:** [Let's Encrypt Challenge Types](https://letsencrypt.org/docs/challenge-types/)
- **Rate Limits:** [Let's Encrypt Rate Limits](https://letsencrypt.org/docs/rate-limits/)

---

## Upgrade Notes: v1.22 (2026-12-19)

cert-manager 1.22 changes four defaults or checks. Each was checked against this cluster before the upgrade, and none applies:

| Change in 1.22 | Here |
|---|---|
| ECDSA keys default to P-384 (was P-256) | every Certificate is RSA |
| Certificates with duplicate SANs are rejected | none have duplicates |
| `literalSubject` is validated more strictly | not used |
| A change to `nameConstraints` triggers a reissue | not used |

11/11 Certificates were Ready after the upgrade, with no reissues.

---

## Related Documentation

- [LAN Gateway](./lan-gateway.md) - Gateway listeners using these certificates
- [ArgoCD](./argocd.md) - GitOps deployment of cert-manager
- [external-dns](./external-dns.md) - Complementary DNS automation

---

**Last Updated:** 2026-12-19
**Status:** Production, Healthy
**Managed By:** ArgoCD (`manifests/applications/cert-manager.yaml`)
**Secrets:** SealedSecret (`manifests/base/cert-manager/cloudflare-sealed.yaml`)
