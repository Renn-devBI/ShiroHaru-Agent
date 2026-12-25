# Changelog

## [1.7.5] - 2026-12-06

### Added
- **Dynamic Server Tiers & Model Selector:** Added reasoning/context tier selection (`Low` to `Ultra High`) paired with per-tier model & variant dropdowns synchronized directly from the server catalog. Users can switch tier or model anytime, including mid-conversation (applies to the next message).
- **Personal Key (Free Plan):** Replaced legacy local key configuration with **Personal Key** exclusively for Free plan users (supporting Google AI Studio and Sandbase), featuring live validation before saving, encrypted local storage, and one-click key removal. Paid and Owner accounts automatically route through the server without extra configuration.
- **Resumable Long Tasks ("Continue Task"):** Added background task state tracking, periodic keep-alive heartbeats, automatic retry with exponential backoff on transient stream errors, and an interactive **Continue Task** banner to resume interrupted tasks from the last step.
- **Persistent Session Context & File Cache:** Added per-session ordered timelines, rolling context compaction near token limits across all models and tiers, and file read caching using content hashes and modification timestamps (unchanged files are reused without redundant disk reads).
- **Local Model File Browser (`.gguf`):** Added a native **Browse `.gguf`...** file picker in Settings to register, switch, and manage local `.gguf` model files.

### Changed & Improved
- **Cleaner UI:** Removed redundant model status pills and badges from the navigation bar, composer selector, settings panels, and System Diagnostics.
- **Agent Reliability & Tool Loop Hardening:** Fixed multi-tool approval queueing, rejected tool state cleanup, infinite plan/tool retry circuit breakers, SSE framing truncation detection, error card XSS escaping, and stream stop cancellation tracking.
