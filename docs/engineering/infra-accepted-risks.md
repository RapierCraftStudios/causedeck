# Infrastructure accepted risks (checkov skips)

Register of the 20 `#checkov:skip` lines and 3 `tflint-ignore` lines in `infra/terraform` (#1002, from #1001).
Each skip cites a `T-INFRA-nn` id below. Review outcome: every skip is kept; none hides a defect that is
cheap to fix without new infrastructure (log buckets, monitoring roles). Fix issues are only needed where
the "Follow-up" column says so; revisit a row when the module changes.

| Id | Threat / accepted risk | Why it is accepted | Follow-up |
| --- | --- | --- | --- |
| T-INFRA-01 | Over-broad `Resource: *` in KMS key policies (CKV_AWS_356/109/111) | In a key policy `*` means this key only; access is limited by principals and conditions; admins cannot use the key and users cannot administer it | none |
| T-INFRA-02 | No RDS enhanced monitoring (CKV_AWS_118) | Needs a monitoring IAM role; Performance Insights and CloudWatch log exports cover Stage B; replica inherits the primary's view | add when Stage B on-call needs OS metrics |
| T-INFRA-03 | DR replica lacks Multi-AZ, log export, own snapshots (CKV_AWS_157/129, CKV2_AWS_60) | Cross-region read replica for DR; Multi-AZ doubles cost without changing the recovery path; logs and tags are managed on the primary | none |
| T-INFRA-04 | No S3 event notifications on document buckets (CKV2_AWS_62) | No event consumers; documents are read through the app | none |
| T-INFRA-05 | No access logs on S3 documents and the ALB (CKV_AWS_18, CKV_AWS_91) | Needs a dedicated log bucket; S3 object access is audited by the app; ALB logs belong to the Stage B observability work | add a log bucket with the observability work |
| T-INFRA-06 | No lifecycle expiry on the documents replica (CKV2_AWS_61) | Legal documents: retention is governed by versioning and the source bucket; expiry would destroy records | none |
| T-INFRA-07 | Public ingress on ports 80/443 (CKV_AWS_260, CKV_DIO_4) | Public by design (Caddy/ALB); port 80 only redirects to HTTPS; SSH is limited to `ssh_allowlist` | none |
| T-INFRA-08 | No DigitalOcean account SSH key on the droplet (CKV_DIO_2) | The deploy key is installed by cloud-init (`deploy_pubkey`); no account key is attached | none |

## Skip inventory

- `aws-rds-postgres/main.tf`: KMS policy 01 (3 skips), primary 02, replica 03 (CKV_AWS_157, CKV_AWS_129, CKV2_AWS_60) and 02 (CKV_AWS_118).
- `aws-s3-documents/main.tf`: KMS policy 01 (3), documents bucket 04 + 05, replica bucket 04 + 05 + 06.
- `aws-alb-multinode/main.tf`: ingress 07, load balancer 05.
- `vps-do-blr1/main.tf`: droplet 08, firewall 07.

## tflint-ignore (`terraform_unused_declarations`)

Three variables are declared for interface compatibility between the Stage B modules and are intentionally
unused today: `aws-ecs-fargate/variables.tf:13`, `aws-s3-documents/variables.tf:29`,
`aws-elasticache/variables.tf:13`. Kept; remove the variable when the module interface is next changed.
