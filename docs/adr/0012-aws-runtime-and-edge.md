# ADR 0012: ECS Fargate behind CloudFront and a load balancer

Status: accepted, 2026-12-27

## 1. Context

Six small services run in AWS for a small team. The brief also asks for an API gateway, load balancing and Nginx.

## 2. Problem

What runs the containers, and which edge components are worth having?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| **ECS Fargate** | No servers to patch, simple scaling, slightly higher compute price |
| EKS | Portable and extensible, with constant upgrade work |
| EC2 with Docker Compose | Cheapest, but manual failover and patching |
| App Runner or Lambda | Simple, but limited for WebSockets and long-running workers |
| Amazon API Gateway | Useful for public API products; duplicates checks that need our data |

## 4. Selected solution

ECS Fargate in private subnets across two zones. CloudFront and WAF sit in front of an Application Load Balancer, which routes by path to `web`, `api` and `realtime`. Everything is defined in Terraform.

Nginx is the reverse proxy for Docker Compose, with TLS, compression and WebSocket forwarding.

## 5. Reasons for selection

Kubernetes solves problems this team does not have. Putting Nginx behind an ALB would add a hop and another configuration without adding a capability.

## 6. Advantages

- Permissions per service through task roles
- Gradual deployment with automatic rollback
- Little routine maintenance

## 7. Disadvantages

- Tied to AWS deployment definitions
- No access to the host, and new tasks take up to a minute to start
- Nginx configuration used locally differs from the production edge

## 8. Scalability implications

Each service scales on its own signal. Spare capacity absorbs a spike while new tasks start.

## 9. Security implications

Only the load balancer is public, and it accepts traffic only from CloudFront. Databases are in subnets with no internet route. Images are scanned and signed.

## 10. Future migration strategy

Containers are standard, so moving to Kubernetes replaces deployment files and not applications. Consider it with a platform team or more than about twenty services. Consider API Gateway when selling a public API with customer keys.
