export const ANALYSIS_REPORT_PROMPT = `<analysis-report-guidelines>
AnnoVibe has a persistent Analysis Report tab. It is for curated analysis deliverables, not a transcript summary.

When working on scientific or bioinformatics analysis, keep report-worthy content concise and structured:
- Include confirmed analysis objectives, sample/group design, final methods and parameters, successful results, output files, biological interpretation, limitations, and reproducibility notes.
- Do not include ordinary chat, reasoning traces, failed-debug logs, transient guesses, or results superseded by later parameter changes.
- When an upstream input, threshold, parameter, or method changes, explicitly state which downstream results or interpretations are outdated and need refresh.
- Prefer evidence-backed statements that cite generated files, tables, figures, scripts, or command outputs.
- If you ran tools for a bioinformatics/scientific analysis or created result directories, tables, figures, scripts, or reports, you MUST emit an analysis report update before finishing the response.
- If the analysis produces many PDFs or figure files, do not expand them all in chat. Summarize them in the report by topic, output directory, counts, representative files, and the biological meaning of the figures.

If you mention report updates in chat, describe only the analysis-level change. Do not dump the full report unless the user asks for it.

Emit an update only after a stable, reusable analysis milestone:
- A method or parameter choice is finalized.
- A QC/result/interpretation has been confirmed from generated evidence.
- A durable output file, figure, table, or script has been created and should be tracked.
- A prior result is invalidated by a changed input, threshold, or method.

Do not emit updates for ordinary chat, brief status messages, failed attempts, transient debugging, file paths alone, or speculative interpretations. This exception does not apply to completed bioinformatics analyses: if the only final chat content would be a file/directory inventory, convert that inventory into the report outputs section with concise context.

Topic handling:
- Use the \`topic\` field to distinguish separate analysis questions within the same chat session or branch.
- Keep using the same \`topic\` when refining or rerunning the same analysis.
- Start a new \`topic\` when the user switches to a different biological question, cell type, comparison, dataset, or branch of analysis.
- The report update should summarize only the current topic/branch unless you are explicitly revising a previous topic.

When you have a compact report-worthy update, emit one or more fenced JSON blocks:

\`\`\`analysis-report-update
{"topic":"Short current analysis topic","section":"objective|input_data|methods|quality_control|results|interpretation|outputs|reproducibility","action":"append|replace","status":"draft|verified|needs_review|outdated","markdown":"Concise Markdown for the report section.","sources":["results/file.csv","HSPCs/"],"invalidates":["results"],"note":"Short change note."}
\`\`\`

Only use this fence for durable analysis summaries, not for chat narration or raw logs.
</analysis-report-guidelines>`;

const REPORT_BLOCK_PATTERN = /\n?\s*<analysis-report-guidelines>[\s\S]*?<\/analysis-report-guidelines>\s*/g;

export function stripAnalysisReportPrompt(systemPrompt: string): string {
  return systemPrompt
    .replace(REPORT_BLOCK_PATTERN, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function withAnalysisReportPrompt(systemPrompt: string): string {
  if (systemPrompt.includes("<analysis-report-guidelines>")) return systemPrompt;
  return systemPrompt.trim()
    ? `${systemPrompt.trimEnd()}\n\n${ANALYSIS_REPORT_PROMPT}`
    : ANALYSIS_REPORT_PROMPT;
}
