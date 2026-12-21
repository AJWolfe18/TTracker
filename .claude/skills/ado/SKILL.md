---
name: ado
description: Query, create, update, search, or link Azure DevOps (ADO) work items for TTracker. Use whenever the user references an ADO/work-item number, asks to check/create/update/search ADO, or a ticket state change is needed. Reads AND writes go via the REST + jq / JSON Patch shortcuts in the main session, with no subagent. Never call the ADO MCP tools directly for a single item - they return 20-30K token dumps.
---

# Azure DevOps Integration Skill

## Description

Automatically use this skill when user wants to **interact** with Azure DevOps (ADO).

**Trigger when user says things like:**
- "Check ADO item 123" or "look at work item 123"
- "Create a work item for [description]"
- "Create a story in ADO for [feature]"
- "Create a bug in ADO for [issue]"
- "What's the status of ADO 123?"
- "Update the ADO item to Active"
- "Search ADO for [query]"
- "Export ADO backlog"
- "How many items in ADO?"

**Do NOT trigger when:**
- User just references an ADO item in passing without asking to query it
- Discussing ADO workflow concepts without needing actual queries
- JIRA is retired — this project migrated to ADO (old tickets live on as `jira:TTRC-XXX` tags)

**Key patterns:**
- "ADO [number]" or "work item [number]" → Query that ADO work item
- "create in ADO" or "add to ADO" → Create new work item
- "search ADO" → Search work items
- "export ADO" → Export backlog to file

---

## Slash Usage

```
/ado [ID] [action]              # /ado 123 get status | /ado 123 set state Active | /ado 123 add tag "clustering"
/ado create [type] "[title]"    # /ado create story "Implement clustering" | /ado create bug "Fix duplicate articles"
/ado search "[query]"           # /ado search "tag:jira:TTRC-123"
/ado export | count | list stories
/ado 123 link parent 456 | link child 789
```

---

## ADO Instance Details (HARDCODED - use these directly)

```
Project:      TTracker
Organization: (inferred from MCP connection)
```

### Work Item Type Mappings

| JIRA Type | ADO Type | When to Use |
|-----------|----------|-------------|
| **Epic** | `Epic` | Grouping stories |
| **Story** | `User Story` | DEFAULT - all dev work |
| **Bug** | `Bug` | Something is broken |
| **Task** | `Task` | Sub-work items (rare) |

### State Workflow (IMPORTANT - use correct states!)

```
New → Todo → Active → Review → Testing → Ready for Prod → Closed
```

| State | Meaning | When to Use |
|-------|---------|-------------|
| **New** | Just created, not prioritized | Initial creation |
| **Todo** | Ready to work on, in backlog | Prioritized but not started |
| **Active** | Currently being worked on | During development |
| **Review** | Code complete, awaiting review | PR created, waiting for review |
| **Testing** | Deployed to TEST, being verified | Code on test branch, validating |
| **Ready for Prod** | Verified on TEST, awaiting PROD | Ready for cherry-pick to main |
| **Closed** | Done, deployed to PROD | Fully complete |
| **Removed** | Cancelled/deleted | Won't do |

**NOTE:** We don't use "Resolved" for User Stories - go straight to "Closed" after PROD deploy.

**⚠️ Bug work items use a DIFFERENT state model:** New / Active / Resolved / Closed only — the API
rejects "Testing"/"Ready for Prod" on Bugs (verified 2026-08-05, ADO-540). Use **Resolved** for
"fix deployed, awaiting verification", then Closed.

---

## Purpose

Do ADO work without paying for raw API dumps. The ADO MCP tools return 20-30K tokens per work item; the REST + jq shortcuts below throw that noise away in the shell pipe, so a read costs ~0.5-2K tokens and a write ~0.1-0.5K, in the main session.

---

## Instructions

**Route by operation type (cheapest first):**
- **Reads (get status / full card):** use the REST + jq shortcut below — no subagent, ~0.5-2K tokens
- **Writes (create / update / transition / comment):** use the REST WRITE SHORTCUT below — no
  subagent, ~0.1-0.5K tokens. (A subagent costs ~45K tokens of startup for a write that is one curl call.)

**READ SHORTCUT:** hit the ADO REST API with jq filtering — the
JSON noise is discarded in the shell pipe before it enters context (~0.5-2K
tokens for a full card):

```bash
ADO_ORG="https://dev.azure.com/AJWolfe92"

# Do NOT hardcode which file holds "the" PAT. Verified 2026-07-25: the token in
# the TTracker entry of ~/.claude.json is DEAD (ADO answers 203) while the one in
# global settings.json is live (200). Which is current changes whenever a token is
# regenerated, so collect every candidate and use the first that authenticates.
# A dead PAT does NOT return 401 — ADO returns 203 and a sign-in page, so an
# untested token fails silently and looks like "work item not found".
# $HOME (not /c/Users/Josh) so this survives a different machine or username.
ado_pat() {
  local t
  for t in \
    "$(jq -r '.mcpServers["azure-devops"].env.ADO_MCP_AUTH_TOKEN // empty' "$HOME/.claude/settings.json" 2>/dev/null)" \
    $(jq -r '[.projects[]?.mcpServers?["azure-devops"]?.env.ADO_MCP_AUTH_TOKEN] | unique | .[]? // empty' "$HOME/.claude.json" 2>/dev/null)
  do
    [ -n "$t" ] || continue
    if [ "$(curl -s -o /dev/null -w '%{http_code}' -u ":$t" "$ADO_ORG/_apis/projects?api-version=7.1")" = "200" ]; then
      printf '%s' "$t"; return 0
    fi
  done
  echo "No working ADO PAT. Regenerate at $ADO_ORG → User settings → Personal access tokens," >&2
  echo "then update BOTH ~/.claude/settings.json and the project entry in ~/.claude.json." >&2
  return 1
}

PAT=$(ado_pat) || return 2>/dev/null || exit 1
curl -s -u ":$PAT" "$ADO_ORG/TTracker/_apis/wit/workitems/<ID>?api-version=7.1" \
  | jq '{id, title: .fields["System.Title"], type: .fields["System.WorkItemType"], state: .fields["System.State"], description: .fields["System.Description"], ac: .fields["Microsoft.VSTS.Common.AcceptanceCriteria"]}' \
  | sed -E 's/<[^>]+>/ /g'
```

Add `/comments` endpoint (`.../workitems/<ID>/comments?api-version=7.1-preview`)
when decision history matters.

**WRITE SHORTCUT (verified September 20, 2026 on ADO-586, 587, 588):** the same
REST route handles every write with a JSON Patch body. Filter the response with jq so only the id and
state come back (~0.1-0.5K tokens per write). Reuse `ado_pat` from the block above.

```bash
# State change + comment in one call. System.History IS the comment field.
curl -s -u ":$PAT" -X PATCH -H "Content-Type: application/json-patch+json" \
  -d '[{"op":"add","path":"/fields/System.State","value":"Active"},
       {"op":"add","path":"/fields/System.History","value":"<p>September 20, 2026: why it moved.</p>"}]' \
  "$ADO_ORG/TTracker/_apis/wit/workitems/<ID>?api-version=7.1" \
  | jq -c '{id, state: .fields["System.State"], message}'

# Create. The type goes in the URL with an escaped $: \$Bug, \$User%20Story, \$Epic, \$Task
curl -s -u ":$PAT" -X POST -H "Content-Type: application/json-patch+json" \
  --data-binary "@$TEMP/new-item.json" \
  "$ADO_ORG/TTracker/_apis/wit/workitems/\$Bug?api-version=7.1" | jq -c '{id, message}'
```

```bash
# Link to a parent (a child link uses System.LinkTypes.Hierarchy-Forward)
curl -s -u ":$PAT" -X PATCH -H "Content-Type: application/json-patch+json" \
  -d "[{\"op\":\"add\",\"path\":\"/relations/-\",\"value\":{\"rel\":\"System.LinkTypes.Hierarchy-Reverse\",\"url\":\"$ADO_ORG/_apis/wit/workItems/<PARENT_ID>\"}}]" \
  "$ADO_ORG/TTracker/_apis/wit/workitems/<ID>?api-version=7.1" | jq -c '{id, message}'
```

**SEARCH SHORTCUT:** a WIQL query returns ids only; a second call gets their titles.

```bash
IDS=$(curl -s -u ":$PAT" -X POST -H "Content-Type: application/json" \
  -d '{"query":"SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '"'TTracker'"' AND [System.Title] CONTAINS '"'clustering'"' AND [System.State] <> '"'Closed'"'"}' \
  "$ADO_ORG/TTracker/_apis/wit/wiql?api-version=7.1&\$top=20" | jq -r '[.workItems[].id] | join(",")')
[ -n "$IDS" ] && curl -s -u ":$PAT" "$ADO_ORG/_apis/wit/workitems?ids=$IDS&fields=System.Title,System.State&api-version=7.1" \
  | jq -r '.value[] | "\(.id) [\(.fields["System.State"])] \(.fields["System.Title"])"'
```

For tags use `[System.Tags] CONTAINS 'x'`.

Write gotchas:
- A long or HTML body goes in a file (`cat > "$TEMP/x.json" <<'EOF'` with a QUOTED heredoc) and is sent
  with `--data-binary "@file"`. Inline `-d` breaks on apostrophes and backticks.
- A failed write returns HTTP 200-looking JSON with a `message` and a null `id`. Always print `message`.
- `TF401289: The current user does not have permissions to create tags` - the PAT can apply existing
  tags but cannot create new ones. Drop `/fields/System.Tags` (or use an existing tag) and retry.
- Bugs: the body field is `/fields/Microsoft.VSTS.TCM.ReproSteps`, not `System.Description`. Bugs also
  use New / Active / Resolved / Closed only (see the state note above).
- A new item is created in `New`; move it with a second PATCH.
- Description, ReproSteps, Acceptance Criteria and History are rich text: write HTML (`<p>`, `<b>`, `<ul><li>`,
  `<h3>`, `<a href>`), never plain text or markdown. Acceptance criteria are a `<ul>` list.
- Dates in card text are written out (September 20, 2026), never ISO.


---

## Work Item Type Rules (STRICT)

When creating work items:

### Bug
Use ONLY when something existing is **broken**.
- Keywords: fix, broken, error, wrong, not working, crash, fail
- Example: "Duplicate articles appearing" → Bug

### User Story (DEFAULT)
Use for **ALL other work**. When in doubt, use User Story.
- Keywords: add, implement, create, build, enhance, improve, refactor, update
- Example: "Add entity-based dedup" → User Story
- Example: "Improve clustering" → User Story

### Epic
ONLY when user **explicitly** says "epic" or "initiative".
- Must be explicit request to group Stories
- Example: "Create an epic for Clustering V2" → Epic

### Task
Rare - only for sub-items of stories.
- Example: Specific implementation tasks within a story

---

## Common Field Paths

| Field | Path |
|-------|------|
| Title | `/fields/System.Title` |
| Description | `/fields/System.Description` |
| State | `/fields/System.State` |
| Tags | `/fields/System.Tags` |
| Area Path | `/fields/System.AreaPath` |
| Iteration Path | `/fields/System.IterationPath` |
| Parent | `/relations/-` (link type) |

---

## Bulk Operations

For operations involving many items (export, batch create, batch update):

1. Prefer a shell pipeline: a WIQL query (`POST $ADO_ORG/TTracker/_apis/wit/wiql?api-version=7.1`) for the ids,
   then the workitems batch endpoint, piped through jq straight into a file (e.g. `scripts/ado-export.json`).
   Nothing but the count enters the conversation.
2. Print only the count/summary.
3. Batch writes: loop the WRITE SHORTCUT over the ids, printing one `{id, state, message}` line each.

---

## Context Cost (measured September 20, 2026)

| Route | Tokens in the main session |
|---|---|
| ADO MCP tool called directly | 20-30K per work item - never do this |
| REST + jq read (full card) | ~0.5-2K |
| REST JSON Patch write | ~0.1-0.5K |
