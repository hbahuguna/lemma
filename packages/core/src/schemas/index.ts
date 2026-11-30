export * from "./common.js";
export * from "./report.js";
export * from "./state.js";
export * from "./evidence.js";
export * from "./persona.js";
export * from "./plugin.js";
export * from "./policy.js";
export * from "./metering.js";
export * from "./cloud.js";
export * from "./checkpoints.js";
export * from "./memory.js";
export * from "./memory-context.js";
export * from "./memory-proposal.js";
export * from "./summary-citations.js";
export * from "./coverage.js";
export * from "./gaps-suppressions.js";
export * from "./score-explanation.js";
export * from "./staleness.js";
export * from "./signatures.js";
export * from "./plan-versions.js";
export * from "./delta-planning.js";
export * from "./selector-registry.js";
export * from "./interaction-recipes.js";
export * from "./browser-checkpoints.js";
export * from "./browser-sessions.js";
export * from "./browser-trace-replay.js";
export * from "./run-progress.js";
export * from "./partial-report.js";

import { zodToJsonSchema } from "zod-to-json-schema";
import { ReportV1Schema } from "./report.js";
import { RunStateSchema, HistorySchema, ProgressSchema } from "./state.js";
import { EvidenceManifestSchema } from "./evidence.js";
import { PersonaContractSchema, PersonaOutputSchema } from "./persona.js";
import { PluginDefinitionSchema } from "./plugin.js";
import { PolicySchema } from "./policy.js";
import {
  MeteringEnvelopeSchema,
  RunStartedEventSchema,
  CheckExecutedEventSchema,
  BrowserMinuteConsumedEventSchema,
  EvidenceByteStoredEventSchema,
  ExportGeneratedEventSchema,
} from "./metering.js";
import {
  QuotaPlanSchema,
  PriceBookSchema,
  EntitlementSchema,
  QueueJobSchema,
  BillingRecordSchema,
  RetentionPolicySchema,
} from "./cloud.js";
import { CheckpointPlanV1Schema } from "./checkpoints.js";
import { TestMemoryRecordV1Schema } from "./memory.js";
import { MemoryContextV1Schema } from "./memory-context.js";
import {
  MemoryProposalResultV1Schema,
  MemoryProposalV1Schema,
} from "./memory-proposal.js";
import {
  SummaryCitationResultV1Schema,
} from "./summary-citations.js";
import { CoverageLinkV1Schema, CoverageLedgerV1Schema } from "./coverage.js";
import {
  GapsSuppressionsLedgerV1Schema,
  TestGapLinkV1Schema,
  TestSuppressionLinkV1Schema,
} from "./gaps-suppressions.js";
import { ScoreExplanationV1Schema } from "./score-explanation.js";
import { MemoryStalenessReportV1Schema } from "./staleness.js";
import {
  FailureSignatureCatalogV1Schema,
  FailureSignatureLinkV1Schema,
} from "./signatures.js";
import {
  PlanVersionDiffV1Schema,
  TestPlanLinkV1Schema,
} from "./plan-versions.js";
import { DeltaTestPlanV1Schema } from "./delta-planning.js";
import {
  SelectorRegistryV1Schema,
  TestSelectorLinkV1Schema,
} from "./selector-registry.js";
import {
  InteractionRecipeProposalV1Schema,
  InteractionRecipeLinkV1Schema,
} from "./interaction-recipes.js";
import {
  BrowserCheckpointLedgerV1Schema,
  BrowserCheckpointLinkV1Schema,
  BrowserResumePlanV1Schema,
} from "./browser-checkpoints.js";
import { RunProgressV1Schema } from "./run-progress.js";
import { PartialReportV1Schema } from "./partial-report.js";
import {
  BrowserProfileCleanupV1Schema,
  BrowserProfileStalenessV1Schema,
  BrowserSessionV1Schema,
} from "./browser-sessions.js";
import {
  BrowserTraceFactsV1Schema,
  BrowserTraceReplayV1Schema,
} from "./browser-trace-replay.js";

export function buildJsonSchemas(): Record<string, unknown> {
  const defs = (name: string, schema: Parameters<typeof zodToJsonSchema>[0]) =>
    zodToJsonSchema(schema, name);
  return {
    "schemas/mcp/tools.v1.json": {
      "schema_version": "lemma.mcp.tools/v1",
      "protocol_revision": "2025-06-18",
      "tools": [
            {
                  "name": "lemma_start",
                  "description": "Start or resume a deterministic lemma run and return its report.",
                  "inputSchema": {
                        "$ref": "./lemma_start.input.schema.json"
                  },
                  "outputSchema": {
                        "$ref": "./lemma_start.output.schema.json"
                  }
            },
            {
                  "name": "lemma_update",
                  "description": "Get run status/progress or request abort for the current/latest run.",
                  "inputSchema": {
                        "$ref": "./lemma_update.input.schema.json"
                  },
                  "outputSchema": {
                        "$ref": "./lemma_update.output.schema.json"
                  }
            },
            {
                  "name": "lemma_report",
                  "description": "Load the latest or specified lemma report for a project root.",
                  "inputSchema": {
                        "$ref": "./lemma_report.input.schema.json"
                  },
                  "outputSchema": {
                        "$ref": "./lemma_report.output.schema.json"
                  }
            },
            {
                  "name": "lemma_settings",
                  "description": "Get or set lemma settings for a project root.",
                  "inputSchema": {
                        "$ref": "./lemma_settings.input.schema.json"
                  },
                  "outputSchema": {
                        "$ref": "./lemma_settings.output.schema.json"
                  }
            },
            {
                  "name": "lemma_demo",
                  "description": "Generate a disposable, test-only demo project.",
                  "inputSchema": {
                        "$ref": "./lemma_demo.input.schema.json"
                  },
                  "outputSchema": {
                        "$ref": "./lemma_demo.output.schema.json"
                  }
            },
            {
                  "name": "lemma_knowledge",
                  "description": "Return deterministic, redacted lemma knowledge/capability information.",
                  "inputSchema": {
                        "$ref": "./lemma_knowledge.input.schema.json"
                  },
                  "outputSchema": {
                        "$ref": "./lemma_knowledge.output.schema.json"
                  }
            }
      ]
},
    "schemas/journey_map/journey_map.v1.schema.json": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "$id": "https://lemma.dev/schemas/journey_map/journey_map.v1.schema.json",
      "title": "Lemma Journey Map v1",
      "type": "object",
      "additionalProperties": false,
      "required": [
            "schema_version",
            "run_id",
            "nodes",
            "edges",
            "checks",
            "summary",
            "text_table"
      ],
      "properties": {
            "schema_version": {
                  "const": "lemma.journey_map/v1"
            },
            "run_id": {
                  "type": [
                        "string",
                        "null"
                  ]
            },
            "nodes": {
                  "type": "array",
                  "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                              "id",
                              "route",
                              "label",
                              "checks",
                              "evidence"
                        ],
                        "properties": {
                              "id": {
                                    "type": "string"
                              },
                              "route": {
                                    "type": "string"
                              },
                              "label": {
                                    "type": "string"
                              },
                              "checks": {
                                    "type": "array",
                                    "items": {
                                          "type": "string"
                                    }
                              },
                              "evidence": {
                                    "type": "array",
                                    "items": {
                                          "type": "string"
                                    }
                              },
                              "screenshot_ref": {
                                    "type": [
                                          "string",
                                          "null"
                                    ]
                              },
                              "evidence_unavailable": {
                                    "type": "boolean"
                              }
                        }
                  }
            },
            "edges": {
                  "type": "array",
                  "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                              "id",
                              "from",
                              "to",
                              "label",
                              "evidence"
                        ],
                        "properties": {
                              "id": {
                                    "type": "string"
                              },
                              "from": {
                                    "type": "string"
                              },
                              "to": {
                                    "type": "string"
                              },
                              "label": {
                                    "type": "string"
                              },
                              "source": {
                                    "type": "string"
                              },
                              "evidence": {
                                    "type": "array",
                                    "items": {
                                          "type": "string"
                                    }
                              },
                              "screenshot_ref": {
                                    "type": [
                                          "string",
                                          "null"
                                    ]
                              },
                              "evidence_unavailable": {
                                    "type": "boolean"
                              }
                        }
                  }
            },
            "checks": {
                  "type": "array",
                  "items": {
                        "type": "object",
                        "additionalProperties": true,
                        "required": [
                              "id",
                              "status",
                              "route",
                              "evidence"
                        ],
                        "properties": {
                              "id": {
                                    "type": "string"
                              },
                              "title": {
                                    "type": "string"
                              },
                              "status": {
                                    "type": "string"
                              },
                              "route": {
                                    "type": "string"
                              },
                              "node_id": {
                                    "type": [
                                          "string",
                                          "null"
                                    ]
                              },
                              "evidence": {
                                    "type": "array",
                                    "items": {
                                          "type": "string"
                                    }
                              }
                        }
                  }
            },
            "summary": {
                  "type": "object",
                  "additionalProperties": true
            },
            "text_table": {
                  "type": "array",
                  "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                              "route",
                              "checks"
                        ],
                        "properties": {
                              "route": {
                                    "type": "string"
                              },
                              "checks": {
                                    "type": "array",
                                    "items": {
                                          "type": "object",
                                          "additionalProperties": false,
                                          "required": [
                                                "id",
                                                "status"
                                          ],
                                          "properties": {
                                                "id": {
                                                      "type": "string"
                                                },
                                                "status": {
                                                      "type": "string"
                                                },
                                                "title": {
                                                      "type": "string"
                                                }
                                          }
                                    }
                              }
                        }
                  }
            }
      }
},
    "schemas/settings/settings.v1.schema.json": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "$id": "https://lemma.dev/schemas/settings/settings.v1.schema.json",
      "title": "Lemma Settings v1",
      "type": "object",
      "additionalProperties": false,
      "required": [
            "schema_version",
            "budget",
            "focus",
            "analytics"
      ],
      "properties": {
            "schema_version": {
                  "const": "lemma.settings/v1"
            },
            "budget": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                        "minutes",
                        "maxChecks"
                  ],
                  "properties": {
                        "minutes": {
                              "type": "integer",
                              "minimum": 0
                        },
                        "maxChecks": {
                              "type": "integer",
                              "minimum": 0
                        }
                  }
            },
            "focus": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                        "project",
                        "url"
                  ],
                  "properties": {
                        "project": {
                              "type": [
                                    "string",
                                    "null"
                              ]
                        },
                        "url": {
                              "type": [
                                    "string",
                                    "null"
                              ]
                        }
                  }
            },
            "analytics": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                        "enabled",
                        "endpoint"
                  ],
                  "properties": {
                        "enabled": {
                              "type": "boolean"
                        },
                        "endpoint": {
                              "type": [
                                    "string",
                                    "null"
                              ]
                        }
                  }
            }
      }
},
    "schemas/release_brief/release_brief.v1.schema.json": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "$id": "https://lemma.dev/schemas/release_brief/release_brief.v1.schema.json",
      "title": "Lemma Release Brief v1",
      "description": "Deterministic stakeholder-facing release brief derived from a lemma report.",
      "type": "object",
      "additionalProperties": false,
      "required": [
            "schema_version",
            "run_id",
            "decision",
            "confidence",
            "coverage",
            "top_findings",
            "blockers",
            "coverage_gaps",
            "next_steps",
            "markdown",
            "html"
      ],
      "properties": {
            "schema_version": {
                  "const": "lemma.release_brief/v1"
            },
            "run_id": {
                  "type": [
                        "string",
                        "null"
                  ]
            },
            "decision": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                        "decision",
                        "rationale",
                        "context"
                  ],
                  "properties": {
                        "decision": {
                              "type": "string",
                              "enum": [
                                    "ship",
                                    "review",
                                    "hold",
                                    "unknown"
                              ]
                        },
                        "rationale": {
                              "type": "string"
                        },
                        "context": {
                              "type": "string"
                        }
                  }
            },
            "confidence": {
                  "type": "object",
                  "additionalProperties": true
            },
            "coverage": {
                  "type": "object",
                  "additionalProperties": true
            },
            "top_findings": {
                  "type": "array",
                  "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                              "id",
                              "title",
                              "severity",
                              "check_id"
                        ],
                        "properties": {
                              "id": {
                                    "type": "string"
                              },
                              "title": {
                                    "type": "string"
                              },
                              "severity": {
                                    "type": "string"
                              },
                              "check_id": {
                                    "type": "string"
                              }
                        }
                  }
            },
            "blockers": {
                  "type": "array",
                  "items": {
                        "type": "object",
                        "additionalProperties": true
                  }
            },
            "coverage_gaps": {
                  "type": "array",
                  "items": {
                        "type": "string"
                  }
            },
            "next_steps": {
                  "type": "array",
                  "items": {
                        "type": "string"
                  }
            },
            "markdown": {
                  "type": "string"
            },
            "html": {
                  "type": "string"
            }
      }
},
    "schemas/agent/manager-message.v1.json": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "$id": "https://lemma.dev/schemas/agent/manager-message.v1.json",
          "title": "Manager message v1",
          "description": "Host-neutral conversational manager message emitted during a lemma assessment session.",
          "type": "object",
          "additionalProperties": false,
          "required": [
                "type",
                "text",
                "generated_at"
          ],
          "properties": {
                "type": {
                      "type": "string",
                      "enum": [
                            "plan",
                            "question",
                            "progress",
                            "summary"
                      ]
                },
                "text": {
                      "type": "string",
                      "description": "Redacted, human-readable message content."
                },
                "generated_at": {
                      "type": "string",
                      "description": "ISO-8601 timestamp (documented volatile field; may differ across runs)."
                },
                "step": {
                      "type": "integer",
                      "minimum": 0
                },
                "run_ids": {
                      "type": "array",
                      "items": {
                            "type": "string"
                      }
                },
                "details": {
                      "type": "object",
                      "description": "Structured, redacted details for the message type.",
                      "additionalProperties": true
                }
          }
    },
    "schemas/report/index.json": {
      schema_version: "lemma.report.schemas/v1",
      report: "report.v1.schema.json",
    },
    "schemas/report/report.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/report/report.v1.schema.json",
      title: "Lemma report v1",
      description: "Machine-readable report emitted by lemma run.",
      ...defs("ReportV1", ReportV1Schema),
    },
    "schemas/state/progress.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/state/progress.v1.schema.json",
      title: "Lemma progress/state v1",
      ...defs("Progress", ProgressSchema),
    },
    "schemas/state/history.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/state/history.v1.schema.json",
      title: "Lemma history v1",
      ...defs("History", HistorySchema),
    },
    "schemas/state/run-state.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/state/run-state.v1.schema.json",
      title: "Lemma run state v1",
      ...defs("RunState", RunStateSchema),
    },
    "schemas/evidence/manifest.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/evidence/manifest.v1.schema.json",
      title: "Lemma evidence manifest v1",
      ...defs("EvidenceManifest", EvidenceManifestSchema),
    },
    "schemas/persona/contract.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/persona/contract.v1.schema.json",
      title: "Lemma persona contract v1",
      ...defs("PersonaContract", PersonaContractSchema),
    },
    "schemas/persona/output.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/persona/output.v1.schema.json",
      title: "Lemma persona output v1",
      ...defs("PersonaOutput", PersonaOutputSchema),
    },
    "schemas/plugin/definition.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/plugin/definition.v1.schema.json",
      title: "Lemma plugin definition v1",
      ...defs("PluginDefinition", PluginDefinitionSchema),
    },
    "schemas/policy/policy.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/policy/policy.v1.schema.json",
      title: "Lemma policy v1",
      ...defs("Policy", PolicySchema),
    },
    "schemas/checkpoints/checkpoint-plan.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/checkpoints/checkpoint-plan.v1.schema.json",
      title: "Lemma checkpoint plan v1",
      ...defs("CheckpointPlanV1", CheckpointPlanV1Schema),
    },
    "schemas/memory/test-memory.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/test-memory.v1.schema.json",
      title: "Lemma test memory v1",
      ...defs("TestMemoryRecordV1", TestMemoryRecordV1Schema),
    },
    "schemas/memory/memory-context.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/memory-context.v1.schema.json",
      title: "Lemma redacted memory context v1",
      ...defs("MemoryContextV1", MemoryContextV1Schema),
    },
    "schemas/memory/memory-proposal.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/memory-proposal.v1.schema.json",
      title: "Lemma LLM memory proposal v1",
      ...defs("MemoryProposalV1", MemoryProposalV1Schema),
    },
    "schemas/memory/memory-proposal-result.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/memory-proposal-result.v1.schema.json",
      title: "Lemma memory proposal result v1",
      ...defs("MemoryProposalResultV1", MemoryProposalResultV1Schema),
    },
    "schemas/memory/summary-citation-result.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/summary-citation-result.v1.schema.json",
      title: "Lemma summary citation result v1",
      ...defs("SummaryCitationResultV1", SummaryCitationResultV1Schema),
    },
    "schemas/memory/test-coverage.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/test-coverage.v1.schema.json",
      title: "Lemma test coverage link v1",
      ...defs("CoverageLinkV1", CoverageLinkV1Schema),
    },
    "schemas/memory/coverage-ledger.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/coverage-ledger.v1.schema.json",
      title: "Lemma coverage ledger v1",
      ...defs("CoverageLedgerV1", CoverageLedgerV1Schema),
    },
    "schemas/memory/test-gap.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/test-gap.v1.schema.json",
      title: "Lemma test gap link v1",
      ...defs("TestGapLinkV1", TestGapLinkV1Schema),
    },
    "schemas/memory/test-suppression.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/test-suppression.v1.schema.json",
      title: "Lemma test suppression link v1",
      ...defs("TestSuppressionLinkV1", TestSuppressionLinkV1Schema),
    },
    "schemas/memory/gaps-suppressions-ledger.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/gaps-suppressions-ledger.v1.schema.json",
      title: "Lemma gaps and suppressions ledger v1",
      ...defs("GapsSuppressionsLedgerV1", GapsSuppressionsLedgerV1Schema),
    },
    "schemas/memory/score-explanation.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/score-explanation.v1.schema.json",
      title: "Lemma score explanation v1",
      ...defs("ScoreExplanationV1", ScoreExplanationV1Schema),
    },
    "schemas/memory/memory-staleness.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/memory-staleness.v1.schema.json",
      title: "Lemma memory staleness report v1",
      ...defs("MemoryStalenessReportV1", MemoryStalenessReportV1Schema),
    },
    "schemas/memory/failure-signature.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/failure-signature.v1.schema.json",
      title: "Lemma failure signature link v1",
      ...defs("FailureSignatureLinkV1", FailureSignatureLinkV1Schema),
    },
    "schemas/memory/failure-signature-catalog.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/failure-signature-catalog.v1.schema.json",
      title: "Lemma failure signature catalog v1",
      ...defs("FailureSignatureCatalogV1", FailureSignatureCatalogV1Schema),
    },
    "schemas/memory/test-plan.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/test-plan.v1.schema.json",
      title: "Lemma test plan version link v1",
      ...defs("TestPlanLinkV1", TestPlanLinkV1Schema),
    },
    "schemas/memory/plan-diff.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/plan-diff.v1.schema.json",
      title: "Lemma plan version diff v1",
      ...defs("PlanVersionDiffV1", PlanVersionDiffV1Schema),
    },
    "schemas/memory/delta-test-plan.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/delta-test-plan.v1.schema.json",
      title: "Lemma delta test plan v1",
      ...defs("DeltaTestPlanV1", DeltaTestPlanV1Schema),
    },
    "schemas/memory/test-selector.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/test-selector.v1.schema.json",
      title: "Lemma test selector link v1",
      ...defs("TestSelectorLinkV1", TestSelectorLinkV1Schema),
    },
    "schemas/memory/selector-registry.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/selector-registry.v1.schema.json",
      title: "Lemma selector registry v1",
      ...defs("SelectorRegistryV1", SelectorRegistryV1Schema),
    },
    "schemas/memory/interaction-recipe.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/interaction-recipe.v1.schema.json",
      title: "Lemma interaction recipe v1",
      ...defs("InteractionRecipeV1", InteractionRecipeLinkV1Schema),
    },
    "schemas/memory/interaction-recipe-proposal.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/interaction-recipe-proposal.v1.schema.json",
      title: "Lemma interaction recipe proposal v1",
      ...defs("InteractionRecipeProposalV1", InteractionRecipeProposalV1Schema),
    },
    "schemas/memory/browser-checkpoint.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/browser-checkpoint.v1.schema.json",
      title: "Lemma browser checkpoint v1",
      ...defs("BrowserCheckpointV1", BrowserCheckpointLinkV1Schema),
    },
    "schemas/memory/browser-checkpoint-ledger.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/browser-checkpoint-ledger.v1.schema.json",
      title: "Lemma browser checkpoint ledger v1",
      ...defs("BrowserCheckpointLedgerV1", BrowserCheckpointLedgerV1Schema),
    },
    "schemas/memory/browser-resume-plan.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/browser-resume-plan.v1.schema.json",
      title: "Lemma browser resume plan v1",
      ...defs("BrowserResumePlanV1", BrowserResumePlanV1Schema),
    },
    "schemas/state/run-progress.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/state/run-progress.v1.schema.json",
      title: "Lemma run progress v1",
      ...defs("RunProgressV1", RunProgressV1Schema),
    },
    "schemas/report/partial-report.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/report/partial-report.v1.schema.json",
      title: "Lemma partial report v1",
      ...defs("PartialReportV1", PartialReportV1Schema),
    },
    "schemas/memory/browser-session.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/browser-session.v1.schema.json",
      title: "Lemma browser session v1",
      ...defs("BrowserSessionV1", BrowserSessionV1Schema),
    },
    "schemas/memory/browser-profile-staleness.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/browser-profile-staleness.v1.schema.json",
      title: "Lemma browser profile staleness v1",
      ...defs("BrowserProfileStalenessV1", BrowserProfileStalenessV1Schema),
    },
    "schemas/memory/browser-profile-cleanup.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/memory/browser-profile-cleanup.v1.schema.json",
      title: "Lemma browser profile cleanup v1",
      ...defs("BrowserProfileCleanupV1", BrowserProfileCleanupV1Schema),
    },
    "schemas/browser/browser-trace-facts.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/browser/browser-trace-facts.v1.schema.json",
      title: "Lemma browser trace facts v1",
      ...defs("BrowserTraceFactsV1", BrowserTraceFactsV1Schema),
    },
    "schemas/browser/browser-trace-replay.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/browser/browser-trace-replay.v1.schema.json",
      title: "Lemma browser trace replay v1",
      ...defs("BrowserTraceReplayV1", BrowserTraceReplayV1Schema),
    },
    "schemas/metering/index.json": {
      schema_version: "lemma.metering.schemas/v1",
      envelope: "envelope.v1.schema.json",
      events: {
        run_started: "run_started.v1.schema.json",
        check_executed: "check_executed.v1.schema.json",
        browser_minute_consumed: "browser_minute_consumed.v1.schema.json",
        evidence_byte_stored: "evidence_byte_stored.v1.schema.json",
        export_generated: "export_generated.v1.schema.json",
      },
    },
    "schemas/metering/envelope.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/metering/envelope.v1.schema.json",
      title: "Lemma usage event envelope v1",
      ...defs("MeteringEnvelope", MeteringEnvelopeSchema),
    },
    "schemas/metering/run_started.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/metering/run_started.v1.schema.json",
      title: "Lemma metering event run_started v1",
      ...defs("RunStartedEvent", RunStartedEventSchema),
    },
    "schemas/metering/check_executed.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/metering/check_executed.v1.schema.json",
      title: "Lemma metering event check_executed v1",
      ...defs("CheckExecutedEvent", CheckExecutedEventSchema),
    },
    "schemas/metering/browser_minute_consumed.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/metering/browser_minute_consumed.v1.schema.json",
      title: "Lemma metering event browser_minute_consumed v1",
      ...defs("BrowserMinuteConsumedEvent", BrowserMinuteConsumedEventSchema),
    },
    "schemas/metering/evidence_byte_stored.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/metering/evidence_byte_stored.v1.schema.json",
      title: "Lemma metering event evidence_byte_stored v1",
      ...defs("EvidenceByteStoredEvent", EvidenceByteStoredEventSchema),
    },
    "schemas/metering/export_generated.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/metering/export_generated.v1.schema.json",
      title: "Lemma metering event export_generated v1",
      ...defs("ExportGeneratedEvent", ExportGeneratedEventSchema),
    },
    "schemas/cloud/quota-plan.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/cloud/quota-plan.v1.schema.json",
      title: "Lemma quota plan v1",
      ...defs("QuotaPlan", QuotaPlanSchema),
    },
    "schemas/cloud/price-book.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/cloud/price-book.v1.schema.json",
      title: "Lemma price book v1",
      ...defs("PriceBook", PriceBookSchema),
    },
    "schemas/cloud/entitlement.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/cloud/entitlement.v1.schema.json",
      title: "Lemma entitlement v1",
      ...defs("Entitlement", EntitlementSchema),
    },
    "schemas/cloud/queue-job.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/cloud/queue-job.v1.schema.json",
      title: "Lemma queue job v1",
      ...defs("QueueJob", QueueJobSchema),
    },
    "schemas/cloud/billing-record.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/cloud/billing-record.v1.schema.json",
      title: "Lemma billing record v1",
      ...defs("BillingRecord", BillingRecordSchema),
    },
    "schemas/cloud/retention-policy.v1.schema.json": {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://lemma.dev/schemas/cloud/retention-policy.v1.schema.json",
      title: "Lemma retention policy v1",
      ...defs("RetentionPolicy", RetentionPolicySchema),
    },
  };
}
