# VS Code Antigravity Manager (`vscode-antigravity-manager`)

Extension for Visual Studio Code and Antigravity IDE designed to explore, inspect, move, transplant, and delete **Google Antigravity (AGY)** **Projects** and **Conversations**.

---

## ✨ Key Features

1. **Unified `Projects & Conversations` View in the Activity Bar**:
   - **Projects with count in parentheses `(N)`**: Automatically reads official project definitions from `~/.gemini/config/projects/*.json` and groups all conversations under each project sorted by last update.
   - **Standalone Conversations (`Conversations (N)`) and Archive (`Untitled Conversations (N)`)**: Conversations not associated with a project (`outside-of-project`) are grouped at the bottom of the view, separating those with an official title from untitled ones.
   - **Deep Inspection of Each Conversation**: Expanding a conversation gives direct access to:
     - 📖 **Open Conversation Viewer** (with the total number of steps in parentheses)
     - 📄 **Artifacts `(N)`**: all `.md` documents and media generated in `brain/<conversation-id>/`
     - 🧪 **Scratch Files `(N)`**: scripts and temporary files created in `brain/<conversation-id>/scratch/`
     - 🤖 **Subagents `(N) · 🪙 <token>`**: sub-conversations invoked via `invoke_subagent`, showing total tokens consumed both on the group and on each individual subagent
   - **`.agents Customizations (N)`**: Automatically detects rules (`AGENTS.md`, `GEMINI.md`, `rules/*.md`) and `SKILL.md` (up to 2 levels deep) across all folders (`folderUris`) associated with each project, supporting `.agents/`, `.agent/`, `_agents/`, and `_agent/`.
2. **Second Inverse Tree Panel `Artifacts & Resources`**:
   - Positioned right below `Projects & Conversations`, it aggregates resources across all projects into five root categories:
     - 📄 **Artifacts `(N)`**: all artifacts across all projects, with immediate display of project and conversation (`📁 <project> · 🕒 <age> · 💬 <chat>`).
     - 🧪 **Scratch Files `(N)`**: all temporary files in `brain/<cid>/scratch/` across all projects.
     - 🤖 **Subagents `(N) · 🪙 <token>`**: all subagent executions, with associated project, parent conversation, and full expansion.
     - ⚙️ **`.agents` Customizations `(N)`**: all rules and skills across all projects (scanned across all project `folderUris`) plus a dedicated **`Global (~/.gemini)`** folder (with a purple icon distinct from the blue project icons) for user-global rules and skills (`~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.gemini/config/`).
     - 🗄️ **Backups `(N)`**: all snapshots saved in `~/.gemini/antigravity/backups/`, expandable to read saved files (`manifest.json`, `.pbtxt`, `brain/...`), open in File Explorer, or delete with confirmation.
   - **Dual sorting/grouping from the panel toolbar**: toggle with one click between **Date-sorted List** (showing `📁 Project` and `💬 Chat` inline) and **Group by Project**.
   - **Quick navigation to Conversation and Project**: from any Artifact/Scratch/Resource you can directly open the parent chat's **Conversation Viewer** or the belonging **Project** folder (current window or new window).
3. **Moving and Transplanting Conversations between Projects (`Move / Transplant Conversation`)**:
   - **Mode 1 — Direct Move (`Riassegna Progetto` / Reassign Project)**: Instantly reassigns the conversation to another project (or to `Outside of Project`), updating:
     - `~/.gemini/antigravity/conversation_summaries.db` (`conversation_summaries` and `conversations_fts` tables),
     - `~/.gemini/antigravity/agyhub_summaries_proto.pb` (with recalculation of Protobuf varint lengths for the workspace submessage),
     - `~/.gemini/antigravity/conversations/<cid>.db` (`trajectory_metadata_blob` table),
     - `~/.gemini/antigravity/antigravity_manager_overrides.json`.
     > **Note on the native Antigravity UI**: Because Antigravity's native sidebar caches the initial list in the workbench, after a direct move simply click once on the conversation in the Antigravity sidebar so it reloads the trajectory (`LoadTrajectory`) and visually moves under the new project.
   - **Mode 2 — Full Transplant into a Sentinel Conversation (`transplant_chat.py` style)**: Copies the 5 SQLite trajectory tables (`steps`, `gen_metadata`, `executor_metadata`, `parent_references`, `battle_mode_infos`) from `<src>.db` to `<dst>.db`, clones the entire `brain/<src>/` folder to `brain/<dst>/`, updates the title in `annotations/<dst>.pbtxt`, and optionally allows removing the source conversation.
4. **Deleting Conversations and Empty Projects with Modal Popup and Automatic Backup (`Delete Conversation` / `Delete Empty Project`)**:
   - **Conversations**: Displays a confirmation modal popup summarizing ID, project, steps, artifacts, and any child subagents, letting you choose between **`Delete (with Backup)`** and **`Delete Permanently (without Backup)`** (`conversations/<cid>.db`, `annotations/<cid>.pbtxt`, and `brain/<cid>/`).
   - **Empty Projects (`0` conversations)**: On projects with no conversations and no subagents, shows the **`Delete Empty Project...`** action (inline trash icon, context menu, and Command Palette). Deletion removes `~/.gemini/config/projects/<uuid>.json`, any dedicated internal folders under `~/.gemini/antigravity/projects/` (without **ever** touching the user's external Git repository folders), and cleans up any orphaned references in `conversation_summaries.db`, `agyhub_summaries_proto.pb`, and `antigravity_manager_overrides.json`, with an option for a preventive backup in `~/.gemini/antigravity/backups/`.
5. **Clean Backup System (`~/.gemini/antigravity/backups/`) and Legacy Cleanup**:
   - Before any deletion (conversation or empty project), move, or transplant, the extension saves a full snapshot with `manifest.json` in `~/.gemini/antigravity/backups/<YYYYMMDD_HHMMSS>_<op>_<id>/`, avoiding leaving `.db.backup_*` files inside `conversations/` or `brain/`.
   - Includes the **`Antigravity: Clean Up Legacy Backup Files (.backup_*)`** command to locate and remove with confirmation old `.db.backup_*` files and `*_backup_*` folders previously generated by `transplant_chat.py`.
6. **Colored Theme Icons, Time Indicators, and Token Usage**:
   - Colored icons via `vscode.ThemeColor` (`charts.blue` for projects/artifacts, `charts.yellow` for conversations/customizations, `charts.purple` for subagents, `charts.orange` for viewer/archive, `charts.green` for scratch).
   - **Last Updated Time and Consumed Tokens**: Next to each conversation, elapsed time and compact total consumed tokens (`🕒 2d · 🪙 14.6k`) are shown, computed by summing `input_tokens`, `cache_read_tokens`, and `output_tokens` from `transcript.jsonl` (including any subagents for main chats, and separately for each subagent). The tooltip provides the full breakdown (`in`, `cache`, `out`, total with subagents), while in the **Conversation Viewer** the timestamp is highlighted in **yellow** (`#eab308` / `--vscode-charts-yellow`).
7. **Interactive `Conversation Viewer` Panel (Webview) and Global Full-Text Search**:
   - Displays the full timeline (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`), automatically resolving `truncated_fields` from `transcript_full.jsonl`, with real-time filtering and global search across all `transcript.jsonl` and `.md` files.

---

## 🗄️ Google Antigravity On-Disk Storage Architecture

| Path | Format | Contents and Role |
| :--- | :--- | :--- |
| `~/.gemini/config/projects/<project-uuid>.json` | JSON | Defines each registered project (`id`, `name`) and the list of resources in `projectResources.resources[]` (`folderUri` or `gitFolder.folderUri`). The `outside-of-project.json` file represents the container for out-of-project conversations. |
| `~/.gemini/antigravity/projects/<project-slug>/` | Directory | Optional internal workspace directory created by Antigravity for managed projects (distinct from the user's external repository folders). |
| `~/.gemini/antigravity/annotations/<cid>.pbtxt` | Protobuf Text | Contains the official title shown in the sidebar (`title: "..."`) and the timestamp `last_user_view_time: {seconds: ...}`. |
| `~/.gemini/antigravity/agyhub_summaries_proto.pb` | Binary Protobuf | Maps `conversation_id -> Record` containing the title, `project_id` (`<project-uuid>` or `outside-of-project`), Protobuf timestamps, and workspace URIs (`file:///...`). |
| `~/.gemini/antigravity/conversation_summaries.db` | SQLite / Protobuf | Fallback database used alongside `agyhub_summaries_proto.pb` to resolve the `conversation_id -> project_id` association. |
| `~/.gemini/antigravity/conversations/<cid>.db` | SQLite | Local conversation trajectory database (`steps`, `gen_metadata`, `executor_metadata`, `parent_references`, `battle_mode_infos` tables). |
| `~/.gemini/antigravity/brain/<cid>/` | Directory | Contains **Artifacts** (`.md`), the `scratch/` subfolder, and JSONL logs in `.system_generated/logs/transcript.jsonl` and `transcript_full.jsonl`. |
| `~/.gemini/antigravity/backups/` | Directory | Folder created by the extension to cleanly store safety backups before deletions or transplants. |

---

## 🧩 Source Code Structure (`src/`)

All source files are fully documented with JSDoc and inline comments:

- [`src/types.ts`](src/types.ts): TypeScript interfaces for the domain model (`ProjectInfo`, `ConversationSummary`, `TokenUsageSummary`, `ArtifactInfo`, `TranscriptStep`, `TranscriptToolCall`, `TranscriptMedia`).
- [`src/services/antigravityDataService.ts`](src/services/antigravityDataService.ts): Core filesystem access service, parsing `.json`, `.pbtxt`, binary Protobuf (`.pb` / `.db`), and `.jsonl`, as well as backup, deletion, move, and SQLite transplant operations.
- [`src/providers/projectsTreeProvider.ts`](src/providers/projectsTreeProvider.ts): Implementation of `ProjectsTreeProvider` (`vscode.TreeDataProvider`) for the hierarchical `Projects & Conversations` view and `AntigravityDecorationProvider` (`vscode.FileDecorationProvider`).
- [`src/providers/resourcesTreeProvider.ts`](src/providers/resourcesTreeProvider.ts): Implementation of `ResourcesTreeProvider` (`vscode.TreeDataProvider`) for the second inverse tree panel `Artifacts & Resources` (date-sorted list or grouped by project).
- [`src/providers/conversationsTreeProvider.ts`](src/providers/conversationsTreeProvider.ts): Secondary provider dedicated to standalone conversations.
- [`src/webview/conversationWebviewPanel.ts`](src/webview/conversationWebviewPanel.ts): Management of the interactive Webview panel for inspecting conversation steps, with yellow time indicators and dynamic filters.
- [`src/extension.ts`](src/extension.ts): Extension entry point (`activate` / `deactivate`) and registration of all commands and configuration listeners.

---

## ⚙️ Settings

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `antigravityManager.appDataPath` | `string` | `""` | Custom path for `~/.gemini/antigravity` (if empty, uses `<HOME>/.gemini/antigravity`). |
| `antigravityManager.additionalProjectPaths` | `string[]` | `[]` | List of additional project folders to display in the Projects view. |
| `antigravityManager.useFullTranscript` | `boolean` | `true` | Automatically resolves truncated fields by reading from `transcript_full.jsonl`. |
| `antigravityManager.hideSubagentsInRoot` | `boolean` | `true` | Hides subagents from the root level, displaying them nested under their parent conversation. |
| `antigravityManager.yellowConversationBadge` | `boolean` | `false` | When enabled, applies a yellow `FileDecoration` (`charts.yellow`) with a compact badge (`2d`, `5d`, `1M`) on conversations in the TreeView. |
| `antigravityManager.backupBeforeModify` | `boolean` | `true` | Automatically creates a full backup in `~/.gemini/antigravity/backups/` before deleting, moving, or transplanting a conversation. |

---

## 🚀 Building, Debugging, and Permanent Installation

### 1. Running in Debug Mode (`F5`)
1. Clone the repository and open the project folder (`vscode-antigravity-manager`) in VS Code.
2. Install dependencies and compile the TypeScript code:
   ```bash
   npm install
   npm run compile
   ```
3. Press **`F5`** to launch the **Extension Development Host** window with the extension active.

### 2. Permanent Installation (without Debug) via `.vsix` Package
To have the **Antigravity Manager** icon permanently available in the left sidebar (Activity Bar) of VS Code or Antigravity IDE:

1. Generate the `.vsix` package from the project folder:
   ```bash
   npx @vscode/vsce package --allow-missing-repository
   ```
   *(or `npm run package` if `@vscode/vsce` is installed)*. This creates `vscode-antigravity-manager-0.3.0.vsix`.
2. In VS Code / Antigravity IDE:
   - Open the **Extensions** view (`Ctrl+Shift+X`), click the **`...`** menu in the top-right corner, and choose **`Install from VSIX...`** (or open the Command Palette with `Ctrl+Shift+P` and search for **`Extensions: Install from VSIX...`**).
   - Select the `vscode-antigravity-manager-0.3.0.vsix` file.

### 3. Quick Alternative: Symlink / Copy into the `extensions` Folder
If you want every change compiled with `npm run compile` to take effect immediately without regenerating the `.vsix`, you can copy (or create a junction link on Windows) the project folder inside your user extensions directory:
- **For VS Code**: `%USERPROFILE%\.vscode\extensions\vscode-antigravity-manager-0.3.0`
- **For Antigravity IDE**: `%USERPROFILE%\.antigravity\extensions\vscode-antigravity-manager-0.3.0`

PowerShell example (creates a direct `Junction` link without duplicating files):
```powershell
New-Item -ItemType Junction -Path "$HOME\.antigravity\extensions\vscode-antigravity-manager-0.3.0" -Target "c:\path\to\vscode-antigravity-manager"
```
