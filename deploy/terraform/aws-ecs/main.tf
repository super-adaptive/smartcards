# Smartcards on AWS: one Fargate task behind an HTTPS load balancer, with boards in RDS for PostgreSQL. Bring a VPC
# with public subnets and private ones that reach the internet (NAT), and an ACM certificate. This creates paid resources.

terraform {
  required_version = ">= 1.5"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}

variable "region" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  description = "At least two, in different zones, for the load balancer."
  type        = list(string)
}

variable "private_subnet_ids" {
  description = "At least two, in different zones, for the task and the database."
  type        = list(string)
}

variable "certificate_arn" {
  description = "An issued ACM certificate for the hostname, in this region."
  type        = string
}

variable "storage_url" {
  description = "A postgres:// or supabase:// URL of your own. Null creates an RDS database."
  type        = string
  default     = null
  sensitive   = true
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "registry_auth" {
  description = "Sign-in for a private image outside ECR, such as a GitHub user name and a token with read:packages."
  type        = object({ username = string, password = string })
  default     = null
  sensitive   = true
}

provider "aws" {
  region = var.region
}

data "aws_vpc" "this" {
  id = var.vpc_id
}

locals {
  name         = "smartcards"
  own_database = nonsensitive(var.storage_url == null)
  private_pull = nonsensitive(var.registry_auth != null)

  # RDS refuses unencrypted connections. sslmode=require encrypts without checking the certificate, inside the VPC.
  storage_url = local.own_database ? "postgres://${local.db_user}:${random_password.db.result}@${aws_db_instance.this[0].endpoint}/postgres?sslmode=require" : var.storage_url
  db_user     = "smartcards"

  secrets = merge(
    { SMARTCARDS_STORAGE = local.storage_url },
    var.admin_password == null ? {} : { SMARTCARDS_ADMIN_PASSWORD = var.admin_password },
    var.oidc == null ? {} : { SMARTCARDS_OIDC_CLIENT_SECRET = var.oidc.client_secret },
  )
  # The names are no secret, and Terraform can't loop over a sensitive value.
  secret_names = nonsensitive(toset(keys(local.secrets)))

  settings = merge(
    {
      SMARTCARDS_PUBLIC_URL      = "https://${var.hostname}"
      SMARTCARDS_ADMIN           = var.admin_email
      SMARTCARDS_TRUSTED_PROXIES = data.aws_vpc.this.cidr_block
    },
    nonsensitive(var.oidc == null) ? {} : {
      SMARTCARDS_OIDC_ISSUER    = nonsensitive(var.oidc.issuer)
      SMARTCARDS_OIDC_CLIENT_ID = nonsensitive(var.oidc.client_id)
    },
    var.settings,
  )
}

# --- Network: the internet reaches the load balancer, that reaches the task, that reaches the database

resource "aws_security_group" "lb" {
  name_prefix = "${local.name}-lb-"
  vpc_id      = var.vpc_id

  ingress {
    description = "HTTP, redirected to HTTPS"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    description = "HTTPS"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = [data.aws_vpc.this.cidr_block]
  }
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group" "app" {
  name_prefix = "${local.name}-app-"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = 4020
    to_port         = 4020
    protocol        = "tcp"
    security_groups = [aws_security_group.lb.id]
  }
  egress {
    description = "The image, the database, the sign-in provider and issue trackers"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_security_group" "db" {
  count       = local.own_database ? 1 : 0
  name_prefix = "${local.name}-db-"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]
  }
  lifecycle {
    create_before_destroy = true
  }
}

# --- Database

resource "random_password" "db" {
  length  = 32
  special = false # it goes into a URL
}

resource "aws_db_subnet_group" "this" {
  count      = local.own_database ? 1 : 0
  name       = local.name
  subnet_ids = var.private_subnet_ids
}

resource "aws_db_instance" "this" {
  count                       = local.own_database ? 1 : 0
  identifier                  = local.name
  engine                      = "postgres"
  engine_version              = "17"
  instance_class              = var.db_instance_class
  allocated_storage           = 20
  storage_type                = "gp3"
  storage_encrypted           = true
  username                    = local.db_user
  password                    = random_password.db.result
  db_subnet_group_name        = aws_db_subnet_group.this[0].name
  vpc_security_group_ids      = [aws_security_group.db[0].id]
  backup_retention_period     = 7
  allow_major_version_upgrade = false
  deletion_protection         = true
  final_snapshot_identifier   = "${local.name}-final"
}

# --- Secrets

resource "aws_secretsmanager_secret" "app" {
  for_each    = local.secret_names
  name_prefix = "${local.name}/${each.key}-"
}

resource "aws_secretsmanager_secret_version" "app" {
  for_each      = local.secret_names
  secret_id     = aws_secretsmanager_secret.app[each.key].id
  secret_string = local.secrets[each.key]
}

resource "aws_secretsmanager_secret" "registry" {
  count       = local.private_pull ? 1 : 0
  name_prefix = "${local.name}/registry-"
}

resource "aws_secretsmanager_secret_version" "registry" {
  count         = local.private_pull ? 1 : 0
  secret_id     = aws_secretsmanager_secret.registry[0].id
  secret_string = jsonencode(var.registry_auth)
}

# --- The task

resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/${local.name}"
  retention_in_days = 30
}

resource "aws_iam_role" "execution" {
  name_prefix = "${local.name}-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "secrets" {
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "secretsmanager:GetSecretValue"
      Resource = concat([for s in aws_secretsmanager_secret.app : s.arn], aws_secretsmanager_secret.registry[*].arn)
    }]
  })
}

resource "aws_ecs_cluster" "this" {
  name = local.name
}

resource "aws_ecs_task_definition" "app" {
  family                   = local.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn

  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([merge(
    {
      name         = local.name
      image        = var.image
      essential    = true
      stopTimeout  = 30
      portMappings = [{ containerPort = 4020 }]
      environment  = [for name, value in local.settings : { name = name, value = value }]
      # The version's ARN, so a changed secret makes a new task definition and restarts the task.
      secrets = [for name in local.secret_names : {
        name      = name
        valueFrom = "${aws_secretsmanager_secret.app[name].arn}:::${aws_secretsmanager_secret_version.app[name].version_id}"
      }]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.app.name
          awslogs-region        = var.region
          awslogs-stream-prefix = "app"
        }
      }
    },
    local.private_pull ? { repositoryCredentials = { credentialsParameter = aws_secretsmanager_secret.registry[0].arn } } : {},
  )])
}

resource "aws_ecs_service" "app" {
  name            = local.name
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.app.arn
  launch_type     = "FARGATE"

  # One server per storage: the old task stops before the new one starts, so a deploy has a short interruption.
  desired_count                      = 1
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  availability_zone_rebalancing      = "DISABLED"
  health_check_grace_period_seconds  = 300

  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.app.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = local.name
    container_port   = 4020
  }
  depends_on = [aws_lb_listener.https, aws_iam_role_policy.secrets, aws_iam_role_policy_attachment.execution]
}

# --- Load balancer

resource "aws_lb" "this" {
  name                       = local.name
  load_balancer_type         = "application"
  subnets                    = var.public_subnet_ids
  security_groups            = [aws_security_group.lb.id]
  drop_invalid_header_fields = true
  idle_timeout               = 3600 # live sockets stay open while nobody moves
}

resource "aws_lb_target_group" "app" {
  name                 = local.name
  port                 = 4020
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 10

  health_check {
    path = "/healthz"
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

output "load_balancer" {
  description = "Point the DNS record of the hostname here (a CNAME, or a Route 53 alias)."
  value       = aws_lb.this.dns_name
}

output "url" {
  value = "https://${var.hostname}"
}
