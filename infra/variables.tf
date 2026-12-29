variable "account_id" {
  description = "Cloudflare account ID. Pass via TF_VAR_account_id or terraform.tfvars (gitignored)."
  type        = string
}

variable "d1_database_name" {
  description = "D1 database name. Must match wrangler.jsonc database_name."
  type        = string
  default     = "agent-relay"
}

variable "worker_name" {
  description = "Worker script name. Must match wrangler.jsonc name. The Worker itself is deployed by Wrangler, not Terraform."
  type        = string
  default     = "agent-relay"
}

variable "worker_deployed" {
  description = "Set true only after `wrangler deploy` has created the Worker. Cron triggers and custom domains cannot attach to a missing script."
  type        = bool
  default     = false
}

variable "custom_domain_hostname" {
  description = "Optional hostname to attach to the Worker (for example relay.example.com). Leave empty to skip."
  type        = string
  default     = ""
}

variable "custom_domain_zone_id" {
  description = "Zone ID for custom_domain_hostname. Required when hostname is set."
  type        = string
  default     = ""
}
