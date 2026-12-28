# Smartcards on any Kubernetes cluster that has an ingress controller. The database is yours to bring; with a file: or
# sqlite: storage_url the boards live on a persistent volume instead.

terraform {
  required_version = ">= 1.5"
  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 3.6"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}

variable "kubeconfig" {
  type    = string
  default = "~/.kube/config"
}

variable "kube_context" {
  description = "The kubeconfig context to deploy to. Required, so nothing lands on whichever cluster happens to be current."
  type        = string
}

variable "namespace" {
  type    = string
  default = "smartcards"
}

variable "storage_url" {
  description = "Where boards are kept: postgres://…, supabase://…, file:/data or sqlite:/data/boards.db."
  type        = string
  sensitive   = true
}

variable "storage_size" {
  description = "Size of the volume, used only with file: and sqlite: storage."
  type        = string
  default     = "5Gi"
}

variable "ingress_class" {
  type    = string
  default = "nginx"
}

variable "ingress_annotations" {
  description = "For your ingress controller: long timeouts keep live sockets open, and cert-manager needs its issuer."
  type        = map(string)
  default = {
    "nginx.ingress.kubernetes.io/proxy-read-timeout" = "3600"
    "nginx.ingress.kubernetes.io/proxy-send-timeout" = "3600"
  }
}

variable "tls_secret" {
  description = "The TLS secret of the hostname, made by cert-manager or by hand."
  type        = string
  default     = "smartcards-tls"
}

variable "trusted_proxies" {
  description = "Address ranges the ingress controller calls from (usually the pod network), for the sign-in limit."
  type        = string
}

variable "registry_auth" {
  description = "Sign-in for a private image, such as a GitHub user name and a token with read:packages."
  type        = object({ address = string, username = string, password = string })
  default     = null
  sensitive   = true
}

provider "kubernetes" {
  config_path    = var.kubeconfig
  config_context = var.kube_context
}

locals {
  labels       = { "app.kubernetes.io/name" = "smartcards" }
  on_volume    = nonsensitive(can(regex("^(file|sqlite):", var.storage_url)))
  private_pull = nonsensitive(var.registry_auth != null)

  secrets = merge(
    { SMARTCARDS_STORAGE = var.storage_url },
    var.admin_password == null ? {} : { SMARTCARDS_ADMIN_PASSWORD = var.admin_password },
    var.oidc == null ? {} : {
      SMARTCARDS_OIDC_ISSUER        = var.oidc.issuer
      SMARTCARDS_OIDC_CLIENT_ID     = var.oidc.client_id
      SMARTCARDS_OIDC_CLIENT_SECRET = var.oidc.client_secret
    },
  )
  settings = merge(
    {
      SMARTCARDS_PUBLIC_URL      = "https://${var.hostname}"
      SMARTCARDS_ADMIN           = var.admin_email
      SMARTCARDS_TRUSTED_PROXIES = var.trusted_proxies
    },
    var.settings,
  )
}

resource "kubernetes_namespace_v1" "app" {
  metadata {
    name = var.namespace
  }
}

resource "kubernetes_secret_v1" "app" {
  metadata {
    name      = "smartcards"
    namespace = kubernetes_namespace_v1.app.metadata[0].name
  }
  data = local.secrets
}

resource "kubernetes_config_map_v1" "app" {
  metadata {
    name      = "smartcards"
    namespace = kubernetes_namespace_v1.app.metadata[0].name
  }
  data = local.settings
}

resource "kubernetes_secret_v1" "registry" {
  count = local.private_pull ? 1 : 0
  metadata {
    name      = "smartcards-registry"
    namespace = kubernetes_namespace_v1.app.metadata[0].name
  }
  type = "kubernetes.io/dockerconfigjson"
  data = {
    ".dockerconfigjson" = jsonencode({
      auths = {
        (var.registry_auth.address) = {
          auth = base64encode("${var.registry_auth.username}:${var.registry_auth.password}")
        }
      }
    })
  }
}

resource "kubernetes_persistent_volume_claim_v1" "data" {
  count = local.on_volume ? 1 : 0
  metadata {
    name      = "smartcards-data"
    namespace = kubernetes_namespace_v1.app.metadata[0].name
  }
  spec {
    access_modes = ["ReadWriteOnce"]
    resources {
      requests = { storage = var.storage_size }
    }
  }
  wait_until_bound = false # some storage classes bind only once a pod uses the volume
}

resource "random_password" "config_salt" {
  length = 32
}

resource "kubernetes_deployment_v1" "app" {
  metadata {
    name      = "smartcards"
    namespace = kubernetes_namespace_v1.app.metadata[0].name
    labels    = local.labels
  }
  spec {
    # One server per storage: never more replicas, and the old pod stops before the new one starts.
    replicas = 1
    strategy {
      type = "Recreate"
    }
    selector {
      match_labels = local.labels
    }
    template {
      metadata {
        labels = local.labels
        annotations = {
          # Restarts the pod when a setting changes. Salted, so nobody who can read the pod can test guesses of a secret.
          "smartcards/config" = nonsensitive(sha256(jsonencode([random_password.config_salt.result, local.settings, local.secrets])))
        }
      }
      spec {
        automount_service_account_token  = false
        enable_service_links             = false # else a Service adds SMARTCARDS_* variables of its own
        termination_grace_period_seconds = 30

        security_context {
          run_as_non_root = true
          run_as_user     = 1000
          run_as_group    = 1000
          fs_group        = 1000
        }
        dynamic "image_pull_secrets" {
          for_each = kubernetes_secret_v1.registry
          content {
            name = image_pull_secrets.value.metadata[0].name
          }
        }
        container {
          name  = "smartcards"
          image = var.image

          port {
            name           = "http"
            container_port = 4020
          }
          env_from {
            config_map_ref {
              name = kubernetes_config_map_v1.app.metadata[0].name
            }
          }
          env_from {
            secret_ref {
              name = kubernetes_secret_v1.app.metadata[0].name
            }
          }
          security_context {
            allow_privilege_escalation = false
            read_only_root_filesystem  = true
            capabilities {
              drop = ["ALL"]
            }
          }
          resources {
            requests = { cpu = "250m", memory = "512Mi" }
            limits   = { memory = "1Gi" }
          }
          # The server starts listening once its storage is open, which waits for an unreachable database.
          startup_probe {
            http_get {
              path = "/healthz"
              port = "http"
            }
            period_seconds    = 5
            failure_threshold = 60
          }
          readiness_probe {
            http_get {
              path = "/healthz"
              port = "http"
            }
          }
          liveness_probe {
            http_get {
              path = "/healthz"
              port = "http"
            }
            period_seconds  = 30
            timeout_seconds = 5
          }
          volume_mount {
            name       = "tmp"
            mount_path = "/tmp"
          }
          volume_mount {
            name       = "data"
            mount_path = "/data"
          }
        }
        volume {
          name = "tmp"
          empty_dir {}
        }
        volume {
          name = "data"
          dynamic "persistent_volume_claim" {
            for_each = kubernetes_persistent_volume_claim_v1.data
            content {
              claim_name = persistent_volume_claim.value.metadata[0].name
            }
          }
          dynamic "empty_dir" {
            for_each = local.on_volume ? [] : [1]
            content {}
          }
        }
      }
    }
  }
}

resource "kubernetes_service_v1" "app" {
  metadata {
    name      = "smartcards"
    namespace = kubernetes_namespace_v1.app.metadata[0].name
  }
  spec {
    selector = local.labels
    port {
      name        = "http"
      port        = 80
      target_port = "http"
    }
  }
}

resource "kubernetes_ingress_v1" "app" {
  metadata {
    name        = "smartcards"
    namespace   = kubernetes_namespace_v1.app.metadata[0].name
    annotations = var.ingress_annotations
  }
  spec {
    ingress_class_name = var.ingress_class
    tls {
      hosts       = [var.hostname]
      secret_name = var.tls_secret
    }
    rule {
      host = var.hostname
      http {
        path {
          path      = "/"
          path_type = "Prefix"
          backend {
            service {
              name = kubernetes_service_v1.app.metadata[0].name
              port {
                name = "http"
              }
            }
          }
        }
      }
    }
  }
}

output "url" {
  value = "https://${var.hostname}"
}
