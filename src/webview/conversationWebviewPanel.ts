import * as vscode from 'vscode';
import { AntigravityDataService } from '../services/antigravityDataService';
import { ConversationSummary, TranscriptStep } from '../types';

/**
 * Gestisce il pannello Webview interattivo (`antigravityConversationViewer`) che
 * visualizza l'intera timeline di una conversazione Antigravity (`transcript.jsonl`).
 *
 * Funzionalità principali:
 * - Intestazione riepilogativa con ID conversazione, progetto, numero di step e
 *   indicatore del tempo di ultimo aggiornamento evidenziato in **giallo** (`#eab308`).
 * - Barra rapida degli **Artifacts** con pulsanti cliccabili che aprono i file nell'editor VS Code.
 * - Filtro client-side in tempo reale per testo libero e per tipologia di step
 *   (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`).
 * - Blocchi espandibili `<details>` per il **Thinking Process** (chain-of-thought) e
 *   per gli output dei tool o di sistema, oltre all'elenco dettagliato delle `tool_calls`.
 */
export class ConversationWebviewPanel {
  /** Istanza singleton del pannello Webview attualmente aperto (se presente). */
  public static currentPanel: ConversationWebviewPanel | undefined;

  /** Riferimento al `vscode.WebviewPanel` sottostante. */
  private readonly _panel: vscode.WebviewPanel;

  /** Lista di risorse sottoscritte da rilasciare alla chiusura del pannello. */
  private _disposables: vscode.Disposable[] = [];

  /**
   * Costruttore privato: registra i listener di chiusura e di ricezione messaggi
   * inviati dallo script client-side della Webview (`vscode.postMessage`).
   */
  private constructor(
    panel: vscode.WebviewPanel,
    private readonly dataService: AntigravityDataService
  ) {
    this._panel = panel;
    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    // Riceve i comandi inviati dal JavaScript della Webview (es. click su un pulsante Artifact)
    this._panel.webview.onDidReceiveMessage(
      async (message) => {
        if (
          message.command === 'openFile' &&
          typeof message.filePath === 'string'
        ) {
          const uri = vscode.Uri.file(message.filePath);
          await vscode.window.showTextDocument(uri, { preview: false });
        }
      },
      null,
      this._disposables
    );
  }

  /**
   * Crea un nuovo pannello Webview oppure porta in primo piano e aggiorna quello già esistente.
   *
   * @param dataService Servizio dati per caricare gli step da `transcript.jsonl` / `transcript_full.jsonl`
   * @param conversation Riepilogo della conversazione selezionata
   */
  public static async createOrShow(
    dataService: AntigravityDataService,
    conversation: ConversationSummary
  ): Promise<void> {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    if (ConversationWebviewPanel.currentPanel) {
      ConversationWebviewPanel.currentPanel._panel.reveal(column);
      await ConversationWebviewPanel.currentPanel.update(conversation);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'antigravityConversationViewer',
      `AGY: ${conversation.title}`,
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    ConversationWebviewPanel.currentPanel = new ConversationWebviewPanel(
      panel,
      dataService
    );
    await ConversationWebviewPanel.currentPanel.update(conversation);
  }

  /**
   * Carica gli step della conversazione dal disco e aggiorna il titolo e l'HTML del WebviewPanel.
   */
  public async update(conversation: ConversationSummary): Promise<void> {
    this._panel.title = `AGY: ${conversation.title}`;
    const steps = await this.dataService.getConversationSteps(conversation);
    this._panel.webview.html = this.getHtmlForWebview(conversation, steps);
  }

  /**
   * Effettua l'escape dei caratteri speciali HTML per prevenire injection/XSS
   * quando si visualizzano contenuti testuali, prompt o argomenti JSON dei tool.
   */
  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  /**
   * Costruisce il documento HTML completo per la Webview, includendo foglio di stile CSS
   * (integrato con le variabili tema di VS Code) e script di ricerca/filtro client-side.
   */
  private getHtmlForWebview(
    conversation: ConversationSummary,
    steps: TranscriptStep[]
  ): string {
    const relativeAge = this.dataService.formatRelativeAge(
      conversation.updatedAt
    );

    // Barra dei pulsanti rapidi per aprire gli Artifacts della conversazione
    const artifactsHtml =
      conversation.artifacts.length > 0
        ? `<div class="artifacts-bar">
            <span class="bar-label">Artifacts (${conversation.artifacts.length}):</span>
            ${conversation.artifacts
              .map(
                (a) =>
                  `<button class="pill-btn" data-filepath="${this.escapeHtml(
                    a.filePath
                  )}">📄 ${this.escapeHtml(a.name)}</button>`
              )
              .join('')}
          </div>`
        : '';

    // Costruzione delle card per ciascuno step della conversazione
    const stepsHtml = steps
      .map((step) => {
        const isUser = step.type === 'USER_INPUT';
        const isPlanner = step.type === 'PLANNER_RESPONSE';
        const badgeClass = isUser
          ? 'badge-user'
          : isPlanner
          ? 'badge-planner'
          : 'badge-generic';

        const displayContent = isUser
          ? this.dataService.extractUserRequestText(step.content)
          : step.content || '';

        const thinkingHtml = step.thinking
          ? `<details class="thinking-box">
              <summary>💭 Thinking Process</summary>
              <pre class="pre-wrap">${this.escapeHtml(step.thinking.trim())}</pre>
            </details>`
          : '';

        const toolCallsHtml =
          step.tool_calls && step.tool_calls.length > 0
            ? `<div class="tool-calls">
                ${step.tool_calls
                  .map(
                    (tc) =>
                      `<div class="tool-call-item">
                        <span class="tool-name">🔧 ${this.escapeHtml(tc.name)}</span>
                        ${
                          tc.args
                            ? `<pre class="pre-wrap tool-args">${this.escapeHtml(
                                JSON.stringify(tc.args, null, 2)
                              )}</pre>`
                            : ''
                        }
                      </div>`
                  )
                  .join('')}
              </div>`
            : '';

        const tokensHtml =
          step.input_tokens !== undefined || step.output_tokens !== undefined
            ? `<span class="tokens-meta">In: ${step.input_tokens ?? 0} • Out: ${
                step.output_tokens ?? 0
              } tokens</span>`
            : '';

        const bodyHtml = displayContent
          ? isUser || isPlanner
            ? `<pre class="pre-wrap step-content">${this.escapeHtml(
                displayContent
              )}</pre>`
            : `<details class="tool-output-box">
                <summary>📋 Tool / System Output (${displayContent.length} chars)</summary>
                <pre class="pre-wrap">${this.escapeHtml(displayContent)}</pre>
              </details>`
          : '';

        return `
          <div class="step-card" data-type="${this.escapeHtml(step.type)}">
            <div class="step-header">
              <div>
                <span class="step-index">#${step.step_index}</span>
                <span class="badge ${badgeClass}">${this.escapeHtml(
          step.type
        )}</span>
                <span class="step-source">${this.escapeHtml(step.source)}</span>
              </div>
              <div class="step-right">
                ${tokensHtml}
                <span class="step-time">${this.escapeHtml(
                  step.created_at || ''
                )}</span>
              </div>
            </div>
            ${thinkingHtml}
            ${bodyHtml}
            ${toolCallsHtml}
          </div>
        `;
      })
      .join('');

    return `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${this.escapeHtml(conversation.title)}</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-editor-foreground);
      background-color: var(--vscode-editor-background);
      margin: 0;
      padding: 20px;
      line-height: 1.5;
    }
    .header {
      border-bottom: 1px solid var(--vscode-panel-border);
      padding-bottom: 14px;
      margin-bottom: 16px;
    }
    .header h1 {
      font-size: 1.3rem;
      margin: 0 0 6px 0;
    }
    .meta-row {
      font-size: 0.85rem;
      opacity: 0.9;
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
      align-items: center;
    }
    /* Indicatore del tempo di ultimo aggiornamento evidenziato in giallo */
    .updated-yellow {
      color: var(--vscode-charts-yellow, #eab308);
      font-weight: 600;
    }
    .artifacts-bar {
      margin-top: 12px;
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }
    .bar-label {
      font-size: 0.85rem;
      font-weight: 600;
    }
    .pill-btn {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      padding: 4px 10px;
      cursor: pointer;
      font-size: 0.8rem;
    }
    .pill-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .controls-bar {
      display: flex;
      gap: 10px;
      margin-bottom: 16px;
      align-items: center;
      flex-wrap: wrap;
    }
    .search-input, .type-select {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      padding: 6px 10px;
      border-radius: 4px;
      font-size: 0.9rem;
    }
    .search-input {
      flex: 1;
      min-width: 220px;
    }
    .step-card {
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      padding: 12px 14px;
      margin-bottom: 12px;
      background: var(--vscode-sideBar-background);
    }
    .step-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
      font-size: 0.82rem;
    }
    .step-index {
      font-weight: bold;
      margin-right: 6px;
      opacity: 0.75;
    }
    .badge {
      padding: 2px 7px;
      border-radius: 4px;
      font-weight: 600;
      font-size: 0.75rem;
      margin-right: 6px;
    }
    .badge-user {
      background: #0e639c;
      color: #ffffff;
    }
    .badge-planner {
      background: #2ea043;
      color: #ffffff;
    }
    .badge-generic {
      background: #6e7681;
      color: #ffffff;
    }
    .step-source {
      opacity: 0.7;
    }
    .step-right {
      display: flex;
      gap: 12px;
      align-items: center;
    }
    .tokens-meta {
      opacity: 0.75;
    }
    /* Timestamp del singolo step evidenziato in giallo */
    .step-time {
      color: var(--vscode-charts-yellow, #eab308);
      font-weight: 500;
    }
    .pre-wrap {
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.88rem;
      margin: 6px 0;
    }
    .step-content {
      background: var(--vscode-editor-background);
      padding: 10px;
      border-radius: 4px;
      border: 1px solid var(--vscode-panel-border);
    }
    .thinking-box, .tool-output-box {
      margin: 6px 0;
      padding: 6px 10px;
      border-left: 3px solid var(--vscode-textLink-foreground);
      background: var(--vscode-editor-background);
      border-radius: 3px;
    }
    .thinking-box summary, .tool-output-box summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 0.85rem;
      user-select: none;
    }
    .tool-calls {
      margin-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .tool-call-item {
      background: var(--vscode-editor-background);
      border: 1px dashed var(--vscode-panel-border);
      padding: 6px 10px;
      border-radius: 4px;
    }
    .tool-name {
      font-weight: 600;
      font-size: 0.84rem;
    }
    .tool-args {
      font-size: 0.8rem;
      opacity: 0.9;
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${this.escapeHtml(conversation.title)}</h1>
    <div class="meta-row">
      <span><strong>Conversation ID:</strong> <code>${this.escapeHtml(
        conversation.id
      )}</code></span>
      <span><strong>Project:</strong> ${this.escapeHtml(
        conversation.projectName || 'Conversations'
      )}</span>
      <span><strong>Steps:</strong> (${steps.length})</span>
      <span><strong>Last Updated:</strong> <span class="updated-yellow">🕒 ${this.escapeHtml(
        relativeAge
      )} (${this.escapeHtml(
      conversation.updatedAt.toLocaleString()
    )})</span></span>
    </div>
    ${artifactsHtml}
  </div>

  <div class="controls-bar">
    <input
      type="text"
      id="searchInput"
      class="search-input"
      placeholder="Filtra testo nei messaggi, nel thinking o nelle tool call..."
    />
    <select id="typeFilter" class="type-select">
      <option value="ALL">Tutti gli step</option>
      <option value="USER_INPUT">Solo USER_INPUT</option>
      <option value="PLANNER_RESPONSE">Solo PLANNER_RESPONSE</option>
      <option value="GENERIC">Solo Output (GENERIC)</option>
    </select>
  </div>

  <div id="stepsContainer">
    ${stepsHtml || '<p>Nessuno step trovato in transcript.jsonl.</p>'}
  </div>

  <script>
    const vscode = acquireVsCodeApi();

    document.querySelectorAll('.pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const filePath = btn.getAttribute('data-filepath');
        if (filePath) {
          vscode.postMessage({ command: 'openFile', filePath });
        }
      });
    });

    const searchInput = document.getElementById('searchInput');
    const typeFilter = document.getElementById('typeFilter');
    const cards = Array.from(document.querySelectorAll('.step-card'));

    function applyFilter() {
      const q = (searchInput.value || '').toLowerCase();
      const t = typeFilter.value;

      cards.forEach((card) => {
        const stepType = card.getAttribute('data-type') || '';
        const text = (card.textContent || '').toLowerCase();
        const matchesType = t === 'ALL' || stepType === t;
        const matchesQuery = !q || text.includes(q);
        card.style.display = matchesType && matchesQuery ? 'block' : 'none';
      });
    }

    searchInput.addEventListener('input', applyFilter);
    typeFilter.addEventListener('change', applyFilter);
  </script>
</body>
</html>`;
  }

  /**
   * Rilascia il pannello Webview e tutte le sottoscrizioni attive.
   */
  public dispose(): void {
    ConversationWebviewPanel.currentPanel = undefined;
    this._panel.dispose();
    while (this._disposables.length) {
      const d = this._disposables.pop();
      if (d) {
        d.dispose();
      }
    }
  }
}
