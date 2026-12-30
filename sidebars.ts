import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

// This runs in Node.js - Don't use client-side code here (browser APIs, JSX...)

/**
 * Creating a sidebar enables you to:
 - create an ordered group of docs
 - render a sidebar for each doc of that group
 - provide next/previous navigation

 The sidebars can be generated from the filesystem, or explicitly defined here.

 Create as many sidebars as you want.
 */
const sidebars: SidebarsConfig = {
  // By default, Docusaurus generates a sidebar from the docs folder structure
  tutorialSidebar: [
    'intro',
    {
      type: 'category',
      label: 'Getting Started',
      items: [
        'getting-started/overview',
        'getting-started/hardware',
        'getting-started/prerequisites',
      ],
    },
    {
      type: 'category',
      label: 'Kubernetes Setup',
      items: [
        'kubernetes/installation',
        'kubernetes/cluster-configuration',
        'kubernetes/cluster-maintenance',
      ],
    },
    {
      type: 'category',
      label: 'Networking',
      items: [
        'networking/overview',
        'networking/calico',
        'networking/cloudflare-tunnel',
        'networking/coredns',
        'networking/cluster-topology',
        'networking/terraform',
        'applications/ingress-nginx',
      ],
    },
    {
      type: 'category',
      label: 'Storage',
      items: [
        'storage/synology-csi',
        'storage/iscsi-troubleshooting',
        'storage/pvc-ro-automation',
      ],
    },
    {
      type: 'category',
      label: 'Applications',
      items: [
        {
          type: 'category',
          label: 'GitOps & Automation',
          items: [
            'applications/argocd',
            'applications/argo-workflows',
            'applications/argo-events',
            'applications/chaos-mesh',
          ],
        },
        {
          type: 'category',
          label: 'Observability',
          items: [
            'applications/kube-prometheus-stack',
            'applications/loki',
            'applications/alloy',
            'applications/tempo',
            'applications/unipoller',
            'applications/snmp-exporter',
            'applications/blackbox-exporter',
            'applications/metrics-server',
            'applications/uptime-kuma',
          ],
        },
        {
          type: 'category',
          label: 'Networking & Mesh',
          items: [
            'applications/istio',
            'applications/lan-gateway',
            'applications/metallb',
            'applications/external-dns',
            'applications/cert-manager',
            'applications/oauth2-proxy',
          ],
        },
        {
          type: 'category',
          label: 'Platform',
          items: [
            'applications/zot',
            'applications/velero',
            'applications/vpa',
            'applications/trivy-operator',
            'applications/trivy-vulnerability-remediation',
          ],
        },
        {
          type: 'category',
          label: 'Data Streaming',
          items: [
            'applications/kafka',
            'applications/flink',
            'applications/localstack',
          ],
        },
        {
          type: 'category',
          label: 'Workloads',
          items: [
            'applications/lifeonabike',
          ],
        },
      ],
    },
    {
      type: 'category',
      label: 'Monitoring',
      items: [
        'monitoring/overview',
        'monitoring/grafana-dashboards',
        'monitoring/slos',
      ],
    },
    {
      type: 'category',
      label: 'Development',
      items: [
        'development/pre-commit-ci',
      ],
    },
    {
      type: 'category',
      label: 'Operations',
      items: [
        'operations/runbooks',
        'operations/disaster-recovery',
        'operations/capacity-planning',
        'operations/performance-baseline',
        'operations/infrastructure-history',
      ],
    },
    {
      type: 'category',
      label: 'Security',
      items: [
        'security/secrets-management',
        'security/network-policies',
        'security/pod-security-admission',
        'security/resource-quotas',
        'security/runtime-security',
        'applications/falco',
        'applications/gatekeeper',
      ],
    },
    {
      type: 'category',
      label: 'Troubleshooting',
      items: [
        'troubleshooting/monitoring',
        'troubleshooting/common-issues',
        'troubleshooting/argocd-pvc-protection',
      ],
    },
    {
      type: 'doc',
      id: 'todo',
    },
  ],
};

export default sidebars;
