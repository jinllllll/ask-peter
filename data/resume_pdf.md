<!-- The PDF résumé (/resume.pdf), as approved. tools/resume_pdf.py prints it at deploy time; the address joins the
     Contact line on its own while js/config.js DIRECT_EMAIL_LIVE is on. The site's Résumé page reads data/resume.json. -->

Name: Peter Jin (Peng Jin)
Contact: Seattle, WA · peterjin.dev · linkedin.com/in/peter-jin-410a00200 · github.com/jinllllll
Title: Senior Software Engineer — Agentic Platforms & AI Evaluation Infrastructure
Summary: Platform engineer building the infrastructure that lets LLM agents be evaluated, experimented on and improved in production. 5+ years at Microsoft across agent evaluation and experimentation (Copilot Studio), ML model deployment (Dynamics 365) and large-scale distributed systems (Azure AD); now tech lead of Copilot Studio's AI quality and experimentation platform.

## EXPERIENCE

### Microsoft — Redmond, WA
Senior Software Engineer (Sep 2024 – Present) › Software Engineer II (May 2021 – Sep 2024)

#### Microsoft Copilot Studio — AI Evaluation & Agent Quality · Dec 2024 – Present
_Copilot Studio is Microsoft's enterprise platform for building LLM agents, used by 230,000+ organizations._
- **Offline evaluation platform — founding engineer (1 of 3):** cut change-to-eval time from weeks to minutes by designing the run infrastructure (config-defined test suites, scheduler, parallel workers); the platform now gates every model and orchestration release, running thousands of evaluation runs a week, including multi-turn tests in which an AI plays the user and pursues a goal.
- **Online evaluation platform — founding engineer (1 of 4):** co-built the event-driven pipeline that captures agent traces (planner steps, tool calls, retrieval) and scores millions of production conversations a day with configurable LLM-as-a-judge evaluators.
- **Agent runtime configuration control plane — sole architect:** cut shadow-experiment launch from days (a code deploy) to minutes (an API call) by moving prompts, models and feature flags into versioned config with shadow overrides and an audit trail; adopted across multiple services.
- **Shadow experiment replay platform — sole architect:** built counterfactual evaluation that replays real production conversations against a candidate prompt or model using recorded model I/O; used by partner teams to investigate regressions.
- **AI quality hub (internal quality insights & experimentation platform) — UI, MCP and data layer:** built the hub where hundreds of monthly users and AI agents track quality (offline evals, judge scores, regressions, model scorecards), run shadow and A/B experiments and trace releases end to end; layered data pipelines with data residency and de-identification.
- **Team leadership — tech lead:** led the hub's 4-engineer core team on an AI-native workflow (AI code review on nearly every PR, agent skills for triage and review, gated CI/CD) as the platform grew to 100+ contributors across many teams.
- **Agent runtime upgrade — evaluation partner:** built old-vs-new runtime scorecards and a daily quality report for Copilot Studio's new agent runtime; ran studies on agent cost, retries and model–tool fit that drove runtime fixes.
- **Security & compliance:** led hardening for the evaluation and shadow services (threat models, SDL compliance, service identity, network isolation, supply chain).

#### Business Applications AI (Dynamics 365 / Power Platform) · Aug 2022 – Nov 2024
- Productionized an internal ML training and release platform into a multi-team service for deploying **real-time and batch inference models** with CI/CD and end-to-end model testing; delivered the production identity and access model and migrated all real-time models to shared production compute.
- Architected and shipped the **Business Copilot AI** Dataverse plugins, deployed to millions of customer environments; cut North America rollout from weeks to days by moving to a faster deployment pipeline.

#### Azure Active Directory (now Microsoft Entra ID) — Directory Data Platform · May 2021 – Jul 2022
_Worldwide directory change-distribution pipeline: millions of tenants, in-order, no-loss delivery._
- Designed and built a **restart-safe data-repair system**: partition-parallel repair streams isolated from live sync, preserving ordering.
- Led the tenant-data backfill that kept a GA on schedule (done in 1 week); built operator tooling and backup automation.

### Gensler — San Francisco, CA · Aug 2016 – May 2021
Designer / Design & Technology Lead
- Design and technology lead on landmark projects; built real-time parametric design software that let clients change a design live while visualization, cost estimates, fabrication and construction plans updated instantly.
- **One Embarcadero Center lobby:** 2020 AIA San Francisco Interior Architecture Merit Award, Interior Design Best of Year 2020, cover of _Architectural Record_. Also led the 100 Stockton facade design, now built.

## SIDE PROJECTS
- **peterjin.dev (2026):** this site, an AI agent that answers questions about my work, gated by an LLM judge; versioned judges with pre-registered promotion, live multi-turn agent evals with a simulated user, public incident log.
- **Agent Hub (personal project, started Nov 2026):** built a local dashboard for a fleet of coding agents; designed opt-in automation that requires three AI reviewers to agree and match the user’s choices at least 95% of the time across 20 or more decisions per category.
- **runningPal (2026, personal, in progress):** agentic AI running coach that remembers injuries and adapts training and recovery plans.

## SKILLS
- **Languages:** C#/.NET, Python, Java, JavaScript/TypeScript, KQL
- **Agents & LLM platforms:** agent runtimes and harnesses, tool integration, Model Context Protocol (MCP), prompt and model configuration, agent tracing (planner steps, tool calls), agentic and multi-agent coding workflows (Claude Code, GitHub Copilot)
- **AI evaluation & experimentation:** offline and online evaluation, LLM-as-a-judge, agent and multi-turn conversation evaluation, simulated users, release gating, regression detection, shadow and A/B experimentation, counterfactual replay
- **ML platform:** real-time and batch model deployment, model CI/CD, end-to-end model testing, model registry and versioning
- **Distributed systems & data:** event streaming, in-order and no-loss delivery, checkpointing and recovery, backfill and reconciliation, layered data pipelines, Azure Data Explorer (Kusto), data residency and de-identification
- **Cloud & operations:** Azure, CI/CD, incident response, threat modeling, SDL compliance

## EDUCATION
- **University of California, Berkeley** · Master of Architecture · 2015 – 2016
  Focus: digital and additive manufacturing; partnered with Autodesk on an end-to-end workflow spanning computational form-finding, real-time 3D visualization, real-time cost estimation, and construction and manufacturing tracking.
- **Tianjin University** · Bachelor of Architecture · 2007 – 2011

## INTERESTS
Marathons (Chicago 2026, San Francisco 2025) · mountain biking · snowboarding
