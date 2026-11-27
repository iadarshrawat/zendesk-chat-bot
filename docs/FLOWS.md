# Project flows by customer and operations case

## 1. Overall runtime

```mermaid
flowchart TD
    Customer[Customer in Web Widget] --> Zendesk[Zendesk messaging]
    Zendesk --> Web[Express API and background loops]
    Web --> Inbox[(SQL webhook inbox)]
    Inbox --> Worker[In-process inbox loop]
    Worker --> RAG[Knowledge and Claude]
    RAG --> Cosmos[(Cosmos knowledge)]
    Worker --> Gateway[Sunshine message gateway]
    Gateway --> Zendesk
    Web --> Monitor[Five-minute monitor]
    Monitor --> Tickets[Zendesk ticket conversations]
```

The API acknowledges supported events after SQL commits the batch. It wakes the local inbox loop, and other instances poll the same queue. A shared delivery key deduplicates redeliveries for 30 days after completion. A worker claims each event with a lease and records an attempt before sending a customer-visible reply. A crash before that step allows another worker to resume the event. An unconfirmed attempt stays quarantined for review.

## 2. New conversation and welcome

```mermaid
flowchart TD
    A[conversation:create webhook] --> B{Secret and app ID valid?}
    B -- No --> C[Reject request]
    B -- Yes --> D[Commit event to SQL and acknowledge]
    D --> E[Worker resolves brandId]
    E --> F{Known brand?}
    F -- Yes --> G[Send welcome through gateway]
    F -- No --> H[Record failure for review]
```

The brand ID must match `WIDGET_ID_MR_BRAND` or `WIDGET_ID_COMFORT_ZONE`. Unknown brands never search a different brand's knowledge.

## 3. Normal question or FAQ

```mermaid
flowchart TD
    A[Customer message] --> B{Agent already in control?}
    B -- Yes --> C[Ignore bot turn]
    B -- No --> D{Saved handoff or explicit agent request?}
    D -- Yes --> E[Escalation flow]
    D -- No --> F[Load history and case state]
    F --> G[Plan query and retrieve brand evidence]
    G --> H[Claude drafts structured reply]
    H --> I{Evidence and reply valid?}
    I -- Yes --> J[Send one answer]
    I -- No --> K[Recovery or focused fallback]
    K --> J
```

The answer model drafts the reply and a separate evidence audit checks its claims and link destinations. Missing requested links trigger document retrieval. Sunshine sends verified official links as buttons, and the app records acknowledged buttons for monitoring. A generation timeout uses the latest verified reply or a focused fallback.

## 4. Customer follow-up in the same conversation

```mermaid
flowchart TD
    A[Later customer message] --> B[Inbox orders events per conversation]
    B --> C[Load earlier messages]
    C --> D[Load SQL Server case state]
    D --> E{New topic?}
    E -- No --> F[Use previous case details]
    E -- Yes --> G[Start a fresh case plan]
    F --> H[Retrieve and answer]
    G --> H
    H --> I[Send answer and save state]
```

A follow-up such as “that did not work” can refer to a prior bot answer. Case state survives a web process restart. Warranty intake saves receipt observations before acknowledging them and keeps readable proof while newer photos rotate out of the recent upload list.

## 5. Agent handoff and after-hours form

An agent request begins with a text invitation. The customer agrees, confirms with the button, then submits the latest form. The backend validates the form against the saved request and sends the selected category's configured group ID to Zendesk. It announces transfer after Zendesk confirms it or an ownership lookup verifies Agent Workspace. The warranty intake summary tells the customer when their details are ready for human review. See the [operations guide](OPERATIONS.md#inspect-and-recover).

## 6. Authenticated widget user

```mermaid
flowchart TD
    A[Logged-in website] --> B[Send website session JWT]
    B --> C[Verify RS256 JWKS, issuer, audience, expiry]
    C --> D{Identity verified?}
    D -- No --> E[401 or 503]
    D -- Yes --> F[Sign Zendesk JWT with separate key]
    F --> G[Web Widget loginUser callback]
```

`sub` becomes `external_id`. The endpoint ignores the request body and only claims a verified email when the website supplies `email_verified: true`. Anonymous users can use the widget without calling this authenticated endpoint if Zendesk permits it.

## 7. Knowledge publication

```mermaid
flowchart TD
    A[Private brand archive] --> B[Validate products and manual mapping]
    B --> C{Validation passes?}
    C -- No --> D[Fix package; no upload]
    C -- Yes --> E[Extract and chunk documents]
    E --> F[Voyage document embeddings]
    F --> G[Write brand-partitioned Cosmos snapshot]
    G --> H[Publish active revision]
```

Use `--validate-only` first. Ingestion is an explicit CLI action, never a web request or background startup task. The two bundled archives remain separate, and the vector dimension must match the embedding model output.

## 8. Configurable polling and customer sessions

```mermaid
flowchart TD
    A[At startup, then at configured poll interval] --> B[Export tickets updated within configured lookback]
    B --> K{Ticket already has a saved escalation?}
    K -- Yes --> L[Skip without fetching its chat]
    K -- No --> C[Fetch ticket conversation and confirmed transfers]
    C --> F{Escalation detected?}
    F -- Yes --> G[Save one final escalated entry immediately]
    G --> M[Exclude the whole ticket permanently]
    F -- No --> D[Split at configured customer inactivity gap]
    D --> E{Session due and not completed?}
    E -- No --> N[Wait for another poll]
    E -- Yes --> H[Score with chat through target session]
    H --> I
    I[Save full SQL evaluation] --> J[(SQL Server session metadata in same transaction)]
```

A customer return before `MONITOR_SESSION_IDLE_HOURS` extends the current session. While the ticket has never escalated, a return at or after that gap creates another session in the same ticket. The default gap is two hours and the default `MONITOR_LOOKBACK_HOURS` is five hours. `MONITOR_POLL_INTERVAL_MINUTES` controls polling, with a five-minute default. The evaluator sees the full earlier conversation through the target session, never future outcomes. A unique SQL session ID and an atomic evaluation/completion transaction prevent repeated LLM scoring. A complete, relevant answer is sufficient for satisfied without acknowledgement; silence alone is not. Only tickets updated within the configured lookback enter a poll.

A public agent reply or confirmed transfer ends monitoring permanently for that ticket. A ticket tag or bot message can indicate an attempted escalation. The detecting poll requires transfer or human-agent evidence to write or correct one final `escalated` entry without an inactivity wait or Claude calls. Future polls check the existing SQL escalation outcome before requesting conversation logs, so the exclusion persists after restart, tag removal or reopening. Saved historical escalation rows receive the same exclusion.

## 9. Report and failure recovery

```mermaid
flowchart TD
    A[Private dashboard] --> B{Report bearer key valid?}
    B -- No --> C[401 or 503]
    B -- Yes --> D[Read paginated SQL evaluations]
    D --> E[Apply SQL date, text and score filters]
    E --> F[Return satisfaction breakdown]
```

```mermaid
flowchart TD
    A[Inbox job] --> B{Processing successful?}
    B -- Yes --> C[Mark done]
    B -- No --> D{Message POST delivery uncertain?}
    D -- Yes --> E[Quarantine for manual check]
    D -- No --> F{Five attempts reached?}
    F -- Yes --> G[Mark failed for review]
    F -- No --> H[Backoff and retry]
```

A network failure after Sunshine received a message cannot safely be retried as if it were definitely unsent. The `delivery_uncertain` status prevents an automatic duplicate while this process remains alive. See `OPERATIONS.md` for local queue diagnostics and recovery guidance.
