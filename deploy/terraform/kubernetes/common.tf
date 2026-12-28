# The settings every example shares. docs/deployment.md lists what each environment variable does.

variable "image" {
  description = "The Smartcards image, with a version tag."
  type        = string
}

variable "hostname" {
  description = "The name people use in the browser, such as board.example.com. Its DNS must point at this deployment."
  type        = string
}

variable "admin_email" {
  description = "E-mail address of the first organisation admin."
  type        = string
}

variable "admin_password" {
  description = "Password of the first admin (10 to 200 characters). Null prints a one-time password in the log."
  type        = string
  default     = null
  sensitive   = true
}

variable "oidc" {
  description = "Optional single sign-on. Register https://<hostname>/auth/callback as the redirect URL."
  type = object({
    issuer        = string
    client_id     = string
    client_secret = string
  })
  default   = null
  sensitive = true
}

variable "settings" {
  description = "Further SMARTCARDS_* variables that are not secret, such as SMARTCARDS_GITHUB_API_URL."
  type        = map(string)
  default     = {}
}
