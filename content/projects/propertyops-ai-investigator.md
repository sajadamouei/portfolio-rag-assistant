---
id: propertyops-ai-investigator
title: PropertyOps AI Investigator - Agentic HVAC Investigation Demo
source_type: industry_project
language: en
last_verified: 2026-11-30
repository_url: https://github.com/sajadamouei/propertyops-ai-investigator
live_demo_url: https://ca-propertyops-ai.bravemeadow-1c7ef3e7.northeurope.azurecontainerapps.io/operations
---

# PropertyOps AI Investigator - Agentic HVAC Investigation Demo

## Overview

PropertyOps AI Investigator is an independent AI engineering portfolio project built by Sajad Amouei Sheshkal. It demonstrates how machine learning, an AI agent, retrieval-augmented generation (RAG), and tool orchestration can support the investigation of suspected heating, ventilation, and air conditioning (HVAC) faults. The application includes an interactive Lab for running scenarios and an Operations view for reviewing investigations and approving or rejecting a proposed work order.

## Problem and motivation

Building operations information is fragmented across sensor readings, equipment inventories, maintenance work orders, tenant complaints, and technical documentation. A sensor alert alone may indicate unusual behavior without explaining possible causes or next actions. The project explores how these signals can be brought together into an evidence-based investigation workflow.

## My contribution

Sajad designed, built, tested, and deployed the full portfolio demonstration, including synthetic telemetry and anomaly detection, agent/tool integration, RAG retrieval, the application backend and frontend, and the human approval workflow. It is an independent project, not a system commissioned for or deployed in a real building.

## Architecture and workflow

1. A user selects a simulated scenario in the Lab, such as a heating-valve fault, normal operation, or a custom injected fault.
2. The system creates reproducible synthetic HVAC telemetry and extracts features to detect anomalous operation with Isolation Forest.
3. If an incident is detected, a Gemini-powered agent investigates it through Model Context Protocol (MCP) tools that expose equipment, telemetry, work orders, and tenant complaints from simulated operational datasets.
4. RAG retrieves relevant troubleshooting guidance from project-authored Markdown documents using Sentence Transformers and FAISS.
5. LangGraph coordinates evidence gathering and an assessment that separates observations from possible explanations and recommends a next step.
6. The workflow pauses for human approval before creating a demo work order. Rejecting the proposal means no new work order is created.

## Technologies

AI and machine learning: Python, pandas, NumPy, scikit-learn, Isolation Forest, Gemini, LangChain, LangGraph, MCP, Sentence Transformers, FAISS.

Application: FastAPI, React, TypeScript, Recharts, SQLite-backed workflow checkpoints.

Testing and deployment: pytest, Playwright, Docker, GitHub Actions, Azure Container Apps.

## Anomaly detection and operational evidence

The demonstration uses synthetic sensor data and scenarios representing unusual HVAC behavior. For instance, a heating valve may be open while supply air remains cold. Detection surfaces unusual patterns; agent tools then retrieve simulated complaints, work orders, and sensor histories for context. The resulting analysis is an evidence-based hypothesis, not proof that a particular physical fault occurred.

## Safety and human-in-the-loop design

The agent does not control real HVAC equipment. It must pause at an explicit approval gate before creating a work order in the demo environment. The workflow uses checkpointing to support a recoverable approval process and idempotent work-order creation to avoid duplicate demonstration actions.

## Testing and validation

The repository documents automated pytest tests, Playwright checks, and a GitHub Actions deployment pipeline. Interactive Lab scenarios allow the user to examine pipeline stages, inputs, outputs, and visual evidence. These checks demonstrate application behavior on simulated scenarios; they are not evidence of independently measured fault-detection performance in production buildings.

## Engineering challenges

The project addresses fragmented operational context, grounding LLM assessments in observed evidence, distinguishing suspected causes from confirmed faults, and coordinating an AI workflow that pauses for a human decision. It also brings together anomaly detection, tool use, retrieval, and an accessible web interface in a reproducible demonstration.

## Results and limitations

The result is a deployed interactive portfolio demonstration with a Lab and Operations interface. The project uses simulated sensor readings, CSV-backed operational records, and purpose-written troubleshooting guidance. No live facility systems or maintenance platforms are connected, and it cannot establish real-world diagnostic accuracy or replace a human building operator.

## Public references and demo instructions

Source code and technical README: https://github.com/sajadamouei/propertyops-ai-investigator

Live Operations view: https://ca-propertyops-ai.bravemeadow-1c7ef3e7.northeurope.azurecontainerapps.io/operations

Lab: https://ca-propertyops-ai.bravemeadow-1c7ef3e7.northeurope.azurecontainerapps.io/lab

Project presentation: https://propertyops-ai-presentation.sajad-amouei.workers.dev/

For a first visit, start in the Lab, select Heating Valve Fault, and run the pipeline. Then open Operations to review the incident and approve or reject the proposed demo work order. The Operations view can show no active investigation before a Lab scenario has been run.
