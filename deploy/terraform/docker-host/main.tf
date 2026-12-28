# Smartcards on one Docker host: Caddy gets and renews the HTTPS certificate, and Postgres runs beside the app unless
# storage_url names something else.

terraform {
  required_version = ">= 1.5"
  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 4.7"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}

variable "docker_host" {
  description = "The Docker engine, such as ssh://deploy@board.example.com. Null uses the local one."
  type        = string
  default     = null
}

variable "storage_url" {
  description = "Where boards are kept: file:/data, sqlite:/data/boards.db, postgres://… or supabase://…. Null runs Postgres here."
  type        = string
  default     = null
  sensitive   = true
}

variable "card_types_dir" {
  description = "Optional absolute path on the Docker host with custom card types."
  type        = string
  default     = null
}

variable "registry_auth" {
  description = "Sign-in for a private image, such as a GitHub user name and a token with read:packages."
  type        = object({ address = string, username = string, password = string })
  default     = null
  sensitive   = true
}

variable "subnet" {
  description = "Private network of the containers; the app trusts X-Forwarded-For from it."
  type        = string
  default     = "172.31.250.0/24"
}

provider "docker" {
  host = var.docker_host

  dynamic "registry_auth" {
    for_each = nonsensitive(var.registry_auth != null) ? [1] : []
    content {
      address  = var.registry_auth.address
      username = var.registry_auth.username
      password = var.registry_auth.password
    }
  }
}

locals {
  own_postgres = nonsensitive(var.storage_url == null)
  storage_url  = local.own_postgres ? "postgres://postgres:${random_password.postgres.result}@smartcards-postgres:5432/postgres" : var.storage_url

  env = merge(
    {
      SMARTCARDS_PUBLIC_URL      = "https://${var.hostname}"
      SMARTCARDS_STORAGE         = local.storage_url
      SMARTCARDS_ADMIN           = var.admin_email
      SMARTCARDS_TRUSTED_PROXIES = var.subnet
    },
    var.admin_password == null ? {} : { SMARTCARDS_ADMIN_PASSWORD = var.admin_password },
    var.card_types_dir == null ? {} : { SMARTCARDS_CARD_TYPES = "/card-types" },
    var.oidc == null ? {} : {
      SMARTCARDS_OIDC_ISSUER        = var.oidc.issuer
      SMARTCARDS_OIDC_CLIENT_ID     = var.oidc.client_id
      SMARTCARDS_OIDC_CLIENT_SECRET = var.oidc.client_secret
    },
    var.settings,
  )
}

resource "random_password" "postgres" {
  length  = 32
  special = false # it goes into a URL
}

resource "docker_network" "app" {
  name = "smartcards"
  ipam_config {
    subnet  = var.subnet
    gateway = cidrhost(var.subnet, 1) # named, or every later plan would replace the network
  }
}

resource "docker_volume" "data" {
  name = "smartcards-data"
}

resource "docker_volume" "postgres" {
  name = "smartcards-postgres"
}

resource "docker_volume" "caddy" {
  name = "smartcards-caddy"
}

resource "docker_image" "app" {
  name         = var.image
  keep_locally = true
}

resource "docker_image" "postgres" {
  count        = local.own_postgres ? 1 : 0
  name         = "postgres:17"
  keep_locally = true
}

resource "docker_image" "caddy" {
  name         = "caddy:2"
  keep_locally = true
}

resource "docker_container" "postgres" {
  count   = local.own_postgres ? 1 : 0
  name    = "smartcards-postgres"
  image   = docker_image.postgres[0].image_id
  restart = "unless-stopped"
  env     = ["POSTGRES_PASSWORD=${random_password.postgres.result}"]

  networks_advanced {
    name = docker_network.app.name
  }
  volumes {
    volume_name    = docker_volume.postgres.name
    container_path = "/var/lib/postgresql/data"
  }
}

# One container only: a second server on the same storage is refused. It waits for Postgres by itself, and exits when it
# loses the database, so it must be restarted.
resource "docker_container" "app" {
  name       = "smartcards"
  image      = docker_image.app.image_id
  restart    = "unless-stopped"
  env        = [for name, value in local.env : "${name}=${value}"]
  read_only  = true
  tmpfs      = { "/tmp" = "" }
  depends_on = [docker_container.postgres]

  # Time to save open text and close the storage.
  stop_signal           = "SIGTERM"
  stop_timeout          = 30
  destroy_grace_seconds = 30

  capabilities {
    drop = ["ALL"]
  }
  networks_advanced {
    name = docker_network.app.name
  }
  volumes {
    volume_name    = docker_volume.data.name
    container_path = "/data"
  }
  dynamic "volumes" {
    for_each = var.card_types_dir == null ? [] : [var.card_types_dir]
    content {
      host_path      = volumes.value
      container_path = "/card-types"
      read_only      = true
    }
  }
}

resource "docker_container" "caddy" {
  name    = "smartcards-caddy"
  image   = docker_image.caddy.image_id
  restart = "unless-stopped"

  networks_advanced {
    name = docker_network.app.name
  }
  ports {
    internal = 80
    external = 80
  }
  ports {
    internal = 443
    external = 443
  }
  volumes {
    volume_name    = docker_volume.caddy.name
    container_path = "/data"
  }
  upload {
    file    = "/etc/caddy/Caddyfile"
    content = <<-EOT
      ${var.hostname} {
        reverse_proxy smartcards:4020
      }
    EOT
  }
}

output "url" {
  value = "https://${var.hostname}"
}
