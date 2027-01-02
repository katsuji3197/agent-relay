provider "cloudflare" {
  # Reads CLOUDFLARE_API_TOKEN from the environment. Do not put the token in Terraform files.
}

resource "cloudflare_d1_database" "relay" {
  account_id = var.account_id
  name       = var.d1_database_name
}

# Cron trigger and custom domain require the Worker script to already exist.
# Wrangler creates/updates the script; Terraform only attaches these after deploy.
# Durable Object bindings (including the maid 10s poller) live in wrangler.jsonc.
# Keep the existing 1-minute cron: it still polls relay rooms and also
# re-arms the maid Durable Object alarm if it was lost.
resource "cloudflare_workers_cron_trigger" "poll_discord" {
  count = var.worker_deployed ? 1 : 0

  account_id  = var.account_id
  script_name = var.worker_name
  schedules = [
    { cron = "* * * * *" }
  ]
}

resource "cloudflare_workers_custom_domain" "relay" {
  count = var.worker_deployed && var.custom_domain_hostname != "" ? 1 : 0

  account_id = var.account_id
  hostname   = var.custom_domain_hostname
  service    = var.worker_name
  zone_id    = var.custom_domain_zone_id
}
