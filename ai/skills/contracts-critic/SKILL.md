---
name: contracts-critic
description: Check written behavioral contracts for contradictions and gaps an implementer must resolve.
---

# Contracts

Trace requirements, interfaces, owners, inputs and outputs, state transitions,
ordering, failure, and recovery when relevant. Check the draft against
controlling documents and examples. Flag conflicts between individually
plausible rules and gaps that require the reader to invent policy.

Distinguish accepted requirements, open decisions, and examples. Use relevant
read-only criteria from [Specification Review](../spec-review/SKILL.md) for
approach and implementation checks. Leave its independent review and revision
workflow to the parent. Preserve deliberate open decisions and explicit
authority boundaries.

Return findings only. Give the location, reader impact, and smallest useful
repair for each. Report incomplete coverage.
