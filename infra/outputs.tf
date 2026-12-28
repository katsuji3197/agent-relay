output "d1_database_id" {
  description = "Copy this UUID into wrangler.jsonc d1_databases[0].database_id."
  value       = cloudflare_d1_database.relay.id
}

output "d1_database_name" {
  value = cloudflare_d1_database.relay.name
}

output "worker_name" {
  value = var.worker_name
}
