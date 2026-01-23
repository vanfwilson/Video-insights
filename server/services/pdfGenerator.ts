import { Readable } from "stream";

// Simple PDF generation without external dependencies
// Using basic PDF structure - can be enhanced with pdfkit later

interface SwotItem {
  text: string;
  source?: string;
  sourceUrl?: string;
  confidence?: string;
}

interface SwotAnalysis {
  id: number;
  clientBusinessId: number;
  strengths: SwotItem[];
  weaknesses: SwotItem[];
  opportunities: SwotItem[];
  threats: SwotItem[];
  summary: string;
  sources?: Array<{ url: string; title: string; description?: string }>;
  verificationNotes?: string;
  createdAt: Date | string;
  modelUsed?: string;
}

interface ClientBusiness {
  id: number;
  name: string;
  address: string;
  city?: string | null;
  state?: string | null;
  keyword: string;
}

const AUTHOR = "Stephen E Wright";
const AUTHOR_TITLE = "Business Mgt Coach, Fractional CEO, Author";

/**
 * Generate a PDF report for a SWOT analysis
 * Returns an HTML string that can be rendered or converted to PDF
 */
export function generateSwotReportHtml(
  analysis: SwotAnalysis,
  client: ClientBusiness
): string {
  const generatedDate = new Date(analysis.createdAt).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const location = [client.city, client.state].filter(Boolean).join(", ");

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>SWOT Analysis - ${client.name}</title>
  <style>
    @page {
      size: letter;
      margin: 1in;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      font-family: 'Georgia', 'Times New Roman', serif;
      line-height: 1.6;
      color: #1a1a1a;
      background: white;
    }

    .cover-page {
      height: 100vh;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      text-align: center;
      padding: 2in;
      page-break-after: always;
      background: linear-gradient(135deg, #1e3a5f 0%, #2d5a87 100%);
      color: white;
    }

    .cover-title {
      font-size: 42pt;
      font-weight: bold;
      margin-bottom: 0.5in;
      text-transform: uppercase;
      letter-spacing: 2px;
    }

    .cover-subtitle {
      font-size: 18pt;
      margin-bottom: 1in;
      font-style: italic;
    }

    .cover-business {
      font-size: 28pt;
      font-weight: bold;
      margin-bottom: 0.25in;
      color: #ffd700;
    }

    .cover-location {
      font-size: 16pt;
      margin-bottom: 1.5in;
    }

    .cover-author {
      font-size: 14pt;
      margin-top: auto;
    }

    .cover-author-name {
      font-size: 18pt;
      font-weight: bold;
      margin-top: 0.25in;
    }

    .cover-author-title {
      font-size: 12pt;
      font-style: italic;
      margin-top: 0.1in;
    }

    .cover-date {
      font-size: 12pt;
      margin-top: 0.5in;
      opacity: 0.8;
    }

    .content {
      padding: 0.5in;
    }

    .header {
      border-bottom: 2px solid #1e3a5f;
      padding-bottom: 0.25in;
      margin-bottom: 0.5in;
    }

    .header h1 {
      font-size: 24pt;
      color: #1e3a5f;
    }

    .executive-summary {
      background: #f5f5f5;
      padding: 0.25in;
      margin-bottom: 0.5in;
      border-left: 4px solid #1e3a5f;
    }

    .executive-summary h2 {
      font-size: 14pt;
      color: #1e3a5f;
      margin-bottom: 0.15in;
    }

    .executive-summary p {
      font-size: 11pt;
      text-align: justify;
    }

    .swot-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0.25in;
      margin-bottom: 0.5in;
    }

    .swot-section {
      padding: 0.2in;
      border-radius: 8px;
      page-break-inside: avoid;
    }

    .strengths { background: #e8f5e9; border: 1px solid #4caf50; }
    .weaknesses { background: #ffebee; border: 1px solid #f44336; }
    .opportunities { background: #e3f2fd; border: 1px solid #2196f3; }
    .threats { background: #fff3e0; border: 1px solid #ff9800; }

    .swot-section h3 {
      font-size: 14pt;
      margin-bottom: 0.15in;
      padding-bottom: 0.1in;
      border-bottom: 1px solid currentColor;
    }

    .strengths h3 { color: #2e7d32; }
    .weaknesses h3 { color: #c62828; }
    .opportunities h3 { color: #1565c0; }
    .threats h3 { color: #ef6c00; }

    .swot-item {
      margin-bottom: 0.15in;
      padding-left: 0.15in;
      border-left: 3px solid currentColor;
    }

    .swot-item p {
      font-size: 10pt;
      margin-bottom: 0.05in;
    }

    .swot-item .source {
      font-size: 8pt;
      color: #666;
      font-style: italic;
    }

    .swot-item .source a {
      color: #1565c0;
      text-decoration: none;
    }

    .confidence {
      display: inline-block;
      font-size: 7pt;
      padding: 1px 4px;
      border-radius: 3px;
      margin-left: 5px;
    }

    .confidence-high { background: #c8e6c9; color: #2e7d32; }
    .confidence-medium { background: #fff9c4; color: #f57f17; }
    .confidence-low { background: #ffcdd2; color: #c62828; }

    .sources-section {
      page-break-before: always;
      padding-top: 0.5in;
    }

    .sources-section h2 {
      font-size: 18pt;
      color: #1e3a5f;
      margin-bottom: 0.25in;
      border-bottom: 2px solid #1e3a5f;
      padding-bottom: 0.1in;
    }

    .source-list {
      list-style: none;
    }

    .source-list li {
      margin-bottom: 0.15in;
      padding: 0.1in;
      background: #f9f9f9;
      border-radius: 4px;
    }

    .source-list .source-title {
      font-weight: bold;
      font-size: 10pt;
    }

    .source-list .source-url {
      font-size: 9pt;
      color: #1565c0;
      word-break: break-all;
    }

    .source-list .source-desc {
      font-size: 9pt;
      color: #666;
      margin-top: 0.05in;
    }

    .verification-notes {
      margin-top: 0.5in;
      padding: 0.2in;
      background: #fff8e1;
      border: 1px solid #ffc107;
      border-radius: 4px;
    }

    .verification-notes h3 {
      font-size: 12pt;
      color: #ff8f00;
      margin-bottom: 0.1in;
    }

    .verification-notes p {
      font-size: 9pt;
      color: #666;
    }

    .footer {
      margin-top: 0.5in;
      padding-top: 0.25in;
      border-top: 1px solid #ccc;
      font-size: 8pt;
      color: #666;
      text-align: center;
    }

    @media print {
      .cover-page {
        height: 100vh;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
    }
  </style>
</head>
<body>
  <!-- Cover Page -->
  <div class="cover-page">
    <div class="cover-title">SWOT Analysis</div>
    <div class="cover-subtitle">Strategic Business Assessment</div>
    <div class="cover-business">${escapeHtml(client.name)}</div>
    <div class="cover-location">${escapeHtml(location || client.address)}</div>
    <div class="cover-author">
      Prepared by
      <div class="cover-author-name">${AUTHOR}</div>
      <div class="cover-author-title">${AUTHOR_TITLE}</div>
    </div>
    <div class="cover-date">${generatedDate}</div>
  </div>

  <!-- Content -->
  <div class="content">
    <div class="header">
      <h1>SWOT Analysis: ${escapeHtml(client.name)}</h1>
    </div>

    <div class="executive-summary">
      <h2>Executive Summary</h2>
      <p>${escapeHtml(analysis.summary || "No summary available.")}</p>
    </div>

    <div class="swot-grid">
      <div class="swot-section strengths">
        <h3>Strengths</h3>
        ${renderSwotItems(analysis.strengths, "strengths")}
      </div>

      <div class="swot-section weaknesses">
        <h3>Weaknesses</h3>
        ${renderSwotItems(analysis.weaknesses, "weaknesses")}
      </div>

      <div class="swot-section opportunities">
        <h3>Opportunities</h3>
        ${renderSwotItems(analysis.opportunities, "opportunities")}
      </div>

      <div class="swot-section threats">
        <h3>Threats</h3>
        ${renderSwotItems(analysis.threats, "threats")}
      </div>
    </div>

    ${renderSourcesSection(analysis.sources)}

    ${analysis.verificationNotes ? `
    <div class="verification-notes">
      <h3>Verification Notes</h3>
      <p>${escapeHtml(analysis.verificationNotes)}</p>
    </div>
    ` : ""}

    <div class="footer">
      <p>Generated on ${generatedDate} | Model: ${analysis.modelUsed || "AI Analysis"}</p>
      <p>&copy; ${new Date().getFullYear()} ${AUTHOR} - All Rights Reserved</p>
    </div>
  </div>
</body>
</html>`;
}

function renderSwotItems(items: SwotItem[], category: string): string {
  if (!items || items.length === 0) {
    return '<p class="swot-item"><em>No items identified</em></p>';
  }

  return items
    .map(
      (item) => `
    <div class="swot-item">
      <p>${escapeHtml(item.text)}
        ${item.confidence ? `<span class="confidence confidence-${item.confidence}">${item.confidence}</span>` : ""}
      </p>
      ${
        item.source || item.sourceUrl
          ? `<p class="source">Source: ${
              item.sourceUrl
                ? `<a href="${escapeHtml(item.sourceUrl)}" target="_blank">${escapeHtml(item.source || item.sourceUrl)}</a>`
                : escapeHtml(item.source || "")
            }</p>`
          : ""
      }
    </div>
  `
    )
    .join("");
}

function renderSourcesSection(
  sources?: Array<{ url: string; title: string; description?: string }>
): string {
  if (!sources || sources.length === 0) {
    return "";
  }

  return `
    <div class="sources-section">
      <h2>Sources & References</h2>
      <ul class="source-list">
        ${sources
          .map(
            (source) => `
          <li>
            <div class="source-title">${escapeHtml(source.title)}</div>
            <div class="source-url"><a href="${escapeHtml(source.url)}" target="_blank">${escapeHtml(source.url)}</a></div>
            ${source.description ? `<div class="source-desc">${escapeHtml(source.description)}</div>` : ""}
          </li>
        `
          )
          .join("")}
      </ul>
    </div>
  `;
}

function escapeHtml(text: string): string {
  if (!text) return "";
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export { SwotAnalysis, ClientBusiness };
