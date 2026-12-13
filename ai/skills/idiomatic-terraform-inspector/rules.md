# Terraform

## Patterns to check

| Signal                                | Example                                            | Approach                                                        |
| ------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------- |
| `count` over a collection             | `count = length(var.subnets)` then `[count.index]` | `for_each` keyed by a stable map/set                            |
| Hardcoded value                       | `cidr_block = "10.0.0.0/16"` inline                | promote to a `variable` or `local`                              |
| Plaintext secret                      | `password = "hunter2"` in `.tf` or `.tfvars`       | secrets manager data source; never commit                       |
| Secret as variable `default`          | `variable "token" { default = "sk-..." }`          | no default; inject at apply                                     |
| Unmarked sensitive output             | `output "db_password" { value = ... }`             | `sensitive = true`                                              |
| No provider version constraint        | `required_providers` missing or `version` absent   | pin with `~> X.Y`                                               |
| Unpinned module source                | `source = "...//module"` with no `version`         | pin the module `version`                                        |
| `local-exec` / `remote-exec`          | `provisioner "local-exec" { command = ... }`       | provider resource, cloud-init, or `templatefile()`              |
| `null_resource` doing real work       | `null_resource` with exec triggers                 | real resource, or `terraform_data` if a trigger is truly needed |
| Hardcoded cloud id                    | `ami = "ami-0abc123"` / `account_id = "1234"`      | `data` source lookup                                            |
| Local-only state                      | no `backend` block / local `terraform.tfstate`     | remote backend with locking                                     |
| `depends_on` where a reference exists | `depends_on` on resources already referenced       | rely on implicit dependency                                     |
| Untyped variable                      | `variable "x" {}` with no `type`                   | declare `type` and `description`                                |
| Everything in one `main.tf`           | variables, outputs, resources all in one file      | split `variables.tf` / `outputs.tf`                             |
| Missing tags                          | resource with no `tags` in a tagged project        | `default_tags` or a `locals` tag map                            |
| No `prevent_destroy` on a data store  | database/bucket with no `lifecycle` guard          | add `lifecycle { prevent_destroy = true }`                      |
| Legacy interpolation wrapping         | `region = "${var.region}"` for a bare ref          | **STYLE** — `region = var.region`                               |
| `.terraform.lock.hcl` not committed   | lock file gitignored or absent                     | commit the lock file                                            |
| Unformatted HCL                       | inconsistent indentation / alignment               | **STYLE** — run `terraform fmt`                                 |

## Useful patterns

- `for_each` over a map/set with `each.key`/`each.value`
- `count = var.enabled ? 1 : 0` for a real toggle
- `required_providers` with `~>` constraints + committed lock file
- Remote backend with state locking
- Secrets fetched from a secrets-manager `data` source
- `sensitive = true` on secret variables and outputs
- `data` sources for AMIs, VPCs, AZs, account id
- Typed variables with `description` and `validation`
- `moved` blocks to refactor without destroy/recreate
- Consistent tagging via `default_tags` or a `locals` map
- `lifecycle` (`prevent_destroy` / `create_before_destroy`) where apt
- `templatefile()` for config generation instead of exec
- Clean `main.tf` / `variables.tf` / `outputs.tf` module layout
