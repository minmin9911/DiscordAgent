# Discord Codex Agent

日本語のREADMEはこちら: [README.ja.md](./README.ja.md)  
Japanese README: [README.ja.md](./README.ja.md)

A Discord bot that lets you operate a local Codex CLI running on your Windows PC.
This project is primarily a technical proof of concept and is not recommended as a general-purpose production tool.

This software is **for Windows**. It assumes both Node.js and Codex CLI are running **natively on Windows**. WSL is not the target environment.

You can keep Codex running on a home Windows PC and operate it remotely from Discord. Because Discord also works in a browser, this setup can also be used from lightweight devices such as Chromebooks.

Different Discord channels or threads can be mapped to different Codex sessions. This makes it possible to keep multiple Codex workflows active at the same time, for example one thread per application or project.

Codex can also return files to Discord by emitting `!attach <absolute_path>`.

## What You Can Do

- Remote software development through Discord
- Use Codex as an Obsidian librarian for search, organization, and web clipping workflows
- Extend Codex with custom Skills
- Run secretary-style workflows for Google Calendar, Tasks, and Gmail through separate Skills
- Coordinate travel plans and write back to Google Docs through separate Skills
- Keep Discord open in the Edge sidebar and use Codex as an always-available assistant while browsing

## Subagents

- You can also use Codex subagents.
  - Slash commands such as `/subagent` are not available through DiscordAgent.
  - There is no subagent list view or dedicated management UI, so ask the parent agent when you need subagent information.
  - If you create a persistent subagent that you use across multiple sessions, you can assign the child agent identifier returned by the parent agent to a Discord thread with `!codex session <id>` and then watch that subagent's activity or talk to it directly.

## Requirements

- Node.js running natively on Windows
- A Discord Bot application
- A local Codex CLI running natively on Windows. Normal mode uses `codex app-server` (verified with Codex CLI 0.172.0).
- Codex may require Windows sandbox setup. The legacy `elevated` sandbox can prompt for administrator approval on an unconfigured host. Before using DiscordAgent remotely, start Codex interactively as the Windows user that will run DiscordAgent, complete any required setup, and verify that a sandboxed command runs. Do not run DiscordAgent as administrator for normal operation. [Codex Windows sandbox guide](https://learn.chatgpt.com/docs/windows/windows-sandbox)

## Language

- `APP_LOCALE=ja|en` selects the bot language explicitly.
- If `APP_LOCALE` is omitted, the bot falls back to the Windows OS locale.
- Shared error codes such as `ERR_*` remain common across languages.

## Setup

1. Create your own private Discord server and channel.
2. Create an Application / Bot in Discord Developer Portal.
3. In `Installation`, set `Install Link = None`.
4. In `Bot`, regenerate and save the token if needed, and set `Public Bot = OFF`.
5. Invite the bot with OAuth2 URL Generator using at least the following permissions:
   - `bot` scope
   - `View Channels`
   - `Send Messages`
   - `Send Messages in Threads`
   - `Read Message History`
   - `Attach Files`
6. Enable Discord Developer Mode and copy the target channel ID.

Then prepare the local environment:

```bash
git clone https://github.com/minmin9911/DiscordAgent.git
cd DiscordAgent
copy .env.example .env
```

Edit `.env`, then install dependencies:

```bash
npm install
```

Then start the bot:

```bat
run_DiscordAgent.cmd
```

If DiscordAgent will not perform self-restart operations, you can also run it with:

```bash
npm start
```

## Main `.env` Settings

- `DISCORD_TOKEN`: bot token
- `ALLOWED_CHANNEL_IDS`: allowed Discord channel IDs
- `ALLOWED_USER_IDS`: optional allowlist of user IDs
- `APP_LOCALE`: bot language (`ja` or `en`)
- `SQLITE_PATH`: SQLite database path
- `DEFAULT_AGENT_WORKDIR_ROOT`: root directory for new session working directories (default: `./workspaces`)
- `CODEX_MODE`: usually `cli`
- `CODEX_LIVENESS_CHECK_SEC`: CLI process liveness check interval in seconds (default: 60). Live executions are not stopped based on elapsed time. If liveness cannot be confirmed, the execution lock is retained while checks continue. Use `!queue stopall` to emergency-stop all queues.
- `CODEX_TIMEOUT_SEC`: Legacy timeout in seconds. Applies only to experimental `template` mode; ignored in `cli` mode.
- `INCOMING_ATTACH_DIR`: temp storage directory for incoming attachments
- `INCOMING_ATTACH_TTL_HOURS`: retention period for incoming attachments
- `INCOMING_ATTACH_MAX_BYTES`: per-file attachment limit
- `INSTANCE_LOCK_PORT`: single-instance lock port
- `EXTERNAL_SYNC_ENABLED`: enable external Codex client sync on startup
- `EXTERNAL_SYNC_POLL_SEC`: polling interval in seconds
- `EXTERNAL_SYNC_MAX_BURST`: max externally synced messages per cycle
- `EXTERNAL_SYNC_USER_MAX_CHARS`: max length for externally synced `user_message`
- `SHOW_FINAL_STREAM_LOG`: show `stream_log` in the completion header (default: `true`)

Each completion header includes the current sandbox and approval status for that execution.
When `FORCE_LEGACY_FULL_ACCESS=true`, this status line is hidden.

Newly created app sessions now use `DEFAULT_AGENT_WORKDIR_ROOT/<session_id>` as the default working directory.

## Commands

### Purpose of `!help agent`

Use `!help agent` to **teach DiscordAgent-specific commands (`!trigger` / `!attach`) to the agent**.  
The agent may use this command proactively when needed. The user may also run it explicitly to teach the agent.

- Main targets:
  - `!trigger ...` (user-and-agent shared command)
  - `!attach <absolute_path>` (agent-only command)
- Main uses:
  - before asking the agent to use DiscordAgent commands in a new conversation context
  - when the agent keeps preferring Skills instead of DiscordAgent commands
  - when the agent wants to check command usage by itself

Notes:
- Consecutive `!help agent` calls are blocked by loop protection.

### Basic

- `!help`
- `!ask <instruction>`
- Sending a normal message without `!ask` works the same way.

### Session Management

- `!session new [name]`
- `!session workdir set <absolute_path>`
  - Changes the `working_directory` used by the current session to any directory.
  - If a Codex session is already linked, this override takes priority for future executions sent through DiscordAgent.
  - If no Codex session is linked yet, this directory is used for the next initial Codex launch and is then carried forward as the normal `working_directory`.
- `!session workdir clear`
  - Clears the override set by `!session workdir set`.
- `!session current`
  - Show the current session state.
  - If `working_directory_override` is set, both the base `working_directory` and the override are shown.
- `!session connect <codex_thread_id>`
  - When reconnecting to an existing Codex session, the working-directory override is not applied automatically. If needed, run `!session workdir set ...` after connecting.
- `!model`
  - Show available models for the current session. Descriptions follow `APP_LOCALE` (Japanese or English).
- `!model <number>`
  - Switch the model for the current session.
  - `0` uses the model specified in Codex `config.toml` (default model).
  - The list source is `data/models.yaml`.
  - The list shows model descriptions and Codex credit rates per 1M input / cached input / output tokens.
  - Codex `exec` does not currently provide a model-list API, so this list must be maintained manually unless that feature is added.
- `!model c[oding] [number] [effort]` / `!model o[ffice] [number] [effort]`
  - Select the coding or office model-and-effort profile. `!model c` and `!model o` are aliases.
  - Example: `!model c 3 medium` sets the coding profile to model number 3 in the list with `medium` reasoning effort. The model is saved by name, so later changes to the list order do not affect the profile.
  - Supplying a model number updates the shared definition and selects that profile for this session. Specify effort by name, such as `medium` or `high`; omitting it preserves the existing profile effort. For a new profile, an omitted effort follows Codex configuration.
  - Definitions persist in the database and apply to all sessions following that profile on their next execution. Codex `config.toml` is not modified. Check model numbers with `!model`. An undefined profile must be configured with a model number first.
  - `!model 0` clears the profile selection and follows Codex configuration. Individually numbered models are pinned and do not follow profile changes.
- `!effort`
  - Show reasoning effort values supported by the model selected for this session.
  - On supported models, `ultra` may use additional agents, and usage varies with the task.
- `!effort <number>`
  - Override reasoning effort for this session. `0` follows the selected profile's effort, or Codex `config.toml` when no profile or no profile effort is set.
  - The model, its source (config / coding / office / explicit), and effort are always displayed before the completed response. Profile/config defaults use normal text. Individually pinned models and effort overrides are warned in red, even when their values currently match a profile default.
  - An individual effort override remains selected when switching profiles. Use `!effort 0` to follow the profile effort. Unsupported model/effort combinations are rejected rather than silently changed.
  - Per-model supported values are maintained in `data/models.yaml`.
- `!codex [query]`
- `!codex pick <number>`
- `!codex session <codex_thread_id>`

### Triggers

These commands are primarily intended for agent use, but users can run them directly as well.  
Trigger firing is implemented through Windows Task Scheduler.

- `!trigger add daily HH:mm <prompt>`
  - Add a trigger that runs every day at the specified time.

- `!trigger add weekly Mon,Wed HH:mm <prompt>`
  - Add a trigger that runs every week on the specified day(s) and time.

- `!trigger add monthly <day(1-31)> HH:mm <prompt>`
  - Add a trigger that runs every month on the specified day and time.

- `!trigger add monthly <1-4|last> <Mon|Tue|...> HH:mm <prompt>`
  - Add a trigger that runs every month on the specified nth weekday or last weekday.

- `!trigger add at YYYY-MM-DD HH:mm <prompt>`
  - Add a trigger that runs only once at the specified date and time.

- `!trigger list`
  - Show the list of registered triggers.
  - Disabled triggers are shown in the `[OFF]` section, and enabled triggers are shown in the `[ON]` section.

- `!trigger show <id>`
  - Show details for the specified trigger.
  - The full stored `prompt` is also displayed.

- `!trigger edit <id> <prompt>`
  - Update the `prompt` of the specified trigger.

- `!trigger stop <id>`
  - Stop the specified trigger.

- `!trigger delete <id>`
  - Delete the specified trigger.

- `!trigger env show <id>`
  - Show the execution environment for the specified trigger.
  - Without overrides, this shows `working_directory` / `sandbox_mode`; with overrides, it shows `working_directory(override)` / `sandbox_mode(override)`.

- `!trigger env set workdir <id> <absolute_path>`
  - Set the working directory used only when that trigger runs.

- `!trigger env set sandbox <id> <on|off>`
  - Set the sandbox mode used only when that trigger runs.
  - `on` means `workspace-write`; `off` means `danger-full-access`.

- `!trigger env clear <id>`
  - Clear all execution-environment overrides for the specified trigger.

- `!trigger env clear workdir <id>`
  - Clear only the working-directory override for the specified trigger.

- `!trigger env clear sandbox <id>`
  - Clear only the sandbox override for the specified trigger.

### Maintenance

- `!queue`
- `!now <message>`
  - Add text or attachments to the ordinary request currently running in this Discord thread. Send a normal message instead to queue it.
  - If Codex asks you a question and continues working, use `!now <answer>` to reply in the current turn without waiting for the next one.
  - Use `!now !ok <message>` if the turn started with `!ok`. For a normal request already running with full access, either form works. This does not grant or extend access. Neither form can target a stopping run or a trigger, or retry automatically.
- `!stop` / `!stop this`
  - Request termination of running work and cancel waiting tasks for this thread, without stopping other Codex queues.
  - Discord threads bound to the same Codex UUID share one execution queue and are stopped together.
  - If termination cannot be confirmed, the execution lock is retained; the next task does not start before confirmation.
- `!queue stopall`
  - Cancels queued tasks and requests termination of running executions. If termination cannot be confirmed, the execution lock is retained and rechecked; the next task in that queue does not start.
  - `!stopall` and `!allstop` are also available as shorthand aliases.
- `!queue fix`
- `!sandbox on`
  - Run this session with `workspace-write`. This is the default setting for work inside the current workspace.
- `!sandbox off`
  - Run this session with persistent `danger-full-access`.
- `!sandbox dir add <absolute_path>`
  - Allow access to a folder outside the sandbox without additional approval by explicitly registering that folder.
  - Add an extra allowed directory for this session's Codex thread.
- `!sandbox dir remove <absolute_path>`
  - Remove an extra allowed directory.
- `!sandbox dir list`
  - Show the currently configured extra allowed directories.
- `!sandbox dir clear`
  - Remove all extra allowed directories.
- `!ok`
  - Retry the latest permission-limited request once with `danger-full-access`.
  - `!ok <prompt>` runs that prompt once with full access, similar to a one-shot sudo.
- `!ok <minutes>`
  - Temporarily run this session with `danger-full-access` for the specified number of minutes. The maximum is 60 minutes.
  - `!ok <minutes> <prompt>` runs that prompt with full access, then keeps full access enabled for the specified duration, similar to a time-limited sudo.
- `!ng`
  - Discard the latest permission-limited request.
- `!sync`
- `!sync on` / `!sync off`
- `!sync reset`

## Attachments

- Codex can upload files to Discord by returning `!attach <absolute_path>`.
- User-posted attachments are stored temporarily and passed to Codex as absolute paths on the next execution.
- Attachment-only messages are also treated as executable input and forwarded to Codex.

## Security Notes

The biggest single-point risk in this project is the Discord Bot path itself.
Prioritize the following:

- Do not let third parties install or take over the bot
- Protect the Discord account that manages the bot
- Protect the bot token
- Run the bot on a dedicated Windows machine separated from daily-use devices

## Logs

- `logs/last_run.log`: overwritten on each startup
- `logs/history-YYYY-MM-DD.log`: daily history log

## External Sync

If the same `codex_thread_id` is updated from another client such as Codex CLI or a VSCode extension, DiscordAgent can mirror those updates back into Discord.
This works in future-only mode and does not replay older history.
Updates from external clients are synchronized only after the Codex turn completes, using the user input and final response.

## Restart Behavior

`run_DiscordAgent.cmd` is intended to keep restarting the app in a loop.
That design allows remote restart by killing only the child `node` process while leaving the parent batch process alive.

## Skill Extension Examples

This is not limited to DiscordAgent, but Codex becomes much more useful when extended with Skills.  
Because users can ask Codex to create Skills themselves, you can grow Codex into your own secretary, voice intake endpoint, or browser automation tool. Below are examples of Skills that I actually had Codex create and that I call through DiscordAgent.

・Name: `local-voice-command-intake`  
・Function: Transcribes voice files (`*.ogg`) locally and converts them into an executable request  
・Use: You can send a voice message to Discord and have spoken requests passed to Codex  
・Technology: `faster-whisper`

・Name: `web2markdown-clip`  
・Function: Converts a given URL into Markdown and saves it into an Obsidian Vault  
・Use: You can send articles or reference pages from Discord directly into your knowledge base  
・Technology: `PowerShell`, `Readability`, `Turndown`, `Playwright`

・Name: `google-calendar-rw`  
・Function: Reads, creates, updates, and deletes Google Calendar entries in natural language  
・Use: You can check schedules and adjust plans directly from a Discord conversation  
・Technology: `Google Calendar API`

・Name: `google-gmail-rw`  
・Function: Reads, sends, updates, and trashes Gmail messages in natural language  
・Use: You can review email and draft replies from Discord  
・Technology: `Gmail API`

・Name: `google-tasks-rw`  
・Function: Reads, creates, updates, and deletes Google Tasks in natural language  
・Use: You can organize todos and add tasks from Discord conversations  
・Technology: `Google Tasks API`

・Name: `edge-browser-operator`  
・Function: Operates native Microsoft Edge on Windows through Playwright  
・Use: You can automate browser-based research and routine web tasks from Discord  
・Technology: `Playwright`, `Microsoft Edge`

・Name: `restart-discordagent-windows`  
・Function: Targets and terminates the `node.exe` launched from `run_DiscordAgent.cmd` to restart DiscordAgent  
・Use: You can force a remote, self-destructive restart of DiscordAgent and recover service while away from the machine  
・Technology: `PowerShell`, `Windows process control`

If you tell Codex what you want to do and how you want to operate, Codex can develop Skills tailored to your workflow.

For example, you can ask it to read a company email from Gmail, register the schedule described there in Google Calendar, and add a Google Tasks item to prepare for the meeting described in that email.  
You can also combine email review and calendar updates, such as: “A rescheduling email has arrived, so update the time block of the existing ‘travel’ event in my calendar to match the new time.”
