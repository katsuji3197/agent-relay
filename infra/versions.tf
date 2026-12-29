terraform {
  required_version = ">= 1.5.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5"
    }
  }

  # Default: local state (terraform.tfstate in this directory).
  #
  # Optional remote state on Cloudflare R2 (S3-compatible).
  # Uncomment and fill in non-secret bucket settings. Put access keys in
  # environment variables (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY), never
  # in this file or in Terraform state comments.
  #
  # backend "s3" {
  #   bucket                      = "agent-relay-tfstate"
  #   key                         = "agent-relay/terraform.tfstate"
  #   region                      = "auto"
  #   endpoints                   = { s3 = "https://<ACCOUNT_ID>.r2.cloudflarestorage.com" }
  #   skip_credentials_validation = true
  #   skip_region_validation      = true
  #   skip_requesting_account_id  = true
  #   skip_metadata_api_check     = true
  #   skip_s3_checksum            = true
  #   use_path_style              = true
  # }
}
