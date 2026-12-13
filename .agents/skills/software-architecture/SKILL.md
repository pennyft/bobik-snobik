---
name: software-architecture
description: "Design application architecture or change module boundaries, major features or integrations."
---

# software-architecture

Identify functional requirements, quality attributes, constraints, existing conventions and failure modes. Compare viable options and choose the simplest architecture that meets them; prefer a modular monolith unless distributed deployment is justified. Define module ownership, public interfaces, dependency direction, data ownership and transaction boundaries. Keep domain logic independent of infrastructure where useful; avoid circular dependencies and speculative abstractions. For significant decisions record alternatives, tradeoffs and migration strategy in an ADR. Consider concurrency, retries, idempotency, observability, recovery and compatibility. Validate boundaries with tests or dependency checks. For small changes keep planning proportional.
