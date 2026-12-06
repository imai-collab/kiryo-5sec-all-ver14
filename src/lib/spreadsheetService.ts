import { Problem, Move } from '../types';
import { formatMovesToJapanese } from './shogiUtils';

export function extractSpreadsheetId(input: string): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  // Match standard Google Sheets URL
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  // If user pasted bare ID (Google spreadsheet IDs are typically 44 characters containing alphanumeric and hyphens/underscores)
  if (/^[a-zA-Z0-9-_]{15,}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function extractSpreadsheetGid(input: string): string | null {
  if (!input) return null;
  const match = input.match(/[?&#]gid=([0-9]+)/);
  return match ? match[1] : null;
}

export function sanitizeSheetTitle(rawName?: string | null): string {
  if (!rawName) return '解答一覧';
  const cleaned = rawName
    .replace(/[*?:\\/\[\]]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!cleaned || cleaned.toLowerCase() === 'history') return '解答一覧';
  return cleaned.slice(0, 95);
}

export interface SheetTabInfo {
  sheetId: number;
  title: string;
}

export interface SpreadsheetInfo {
  id: string;
  title: string;
  firstSheetTitle: string;
  sheetTitles: string[];
  sheets: SheetTabInfo[];
}

export async function getSpreadsheetInfo(
  accessToken: string,
  spreadsheetId: string
): Promise<SpreadsheetInfo> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=properties.title,sheets.properties(sheetId,title)`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.error?.message ||
        `スプレッドシートの取得に失敗しました (ステータス: ${res.status})`
    );
  }

  const data = await res.json();
  const rawSheets: any[] = data.sheets || [];
  const sheets: SheetTabInfo[] = rawSheets.map((s) => ({
    sheetId: s.properties?.sheetId ?? 0,
    title: s.properties?.title || 'シート1',
  }));
  const firstSheetTitle = sheets[0]?.title || 'シート1';
  const sheetTitles = sheets.map((s) => s.title);

  return {
    id: spreadsheetId,
    title: data.properties?.title || '詰将棋解答シート',
    firstSheetTitle,
    sheetTitles,
    sheets,
  };
}

const DEFAULT_HEADERS = [
  '問題番号',
  'タイトル',
  '手数',
  '解答手順',
  '初期局面SFEN',
  '最終更新日時',
  '登録者',
  '手順データ',
];

export async function ensureSheetExists(
  accessToken: string,
  spreadsheetId: string,
  targetSheetTitle: string,
  existingInfo?: SpreadsheetInfo
): Promise<{ sheetTitle: string; sheetId?: number }> {
  const desiredTitle = sanitizeSheetTitle(targetSheetTitle);
  const info = existingInfo || (await getSpreadsheetInfo(accessToken, spreadsheetId));

  const existingTab = info.sheets.find((s) => s.title === desiredTitle);
  if (existingTab) {
    return { sheetTitle: existingTab.title, sheetId: existingTab.sheetId };
  }

  // Create new sheet tab inside the spreadsheet
  const addRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: {
                title: desiredTitle,
                gridProperties: {
                  frozenRowCount: 1,
                },
              },
            },
          },
        ],
      }),
    }
  );

  if (!addRes.ok) {
    const errData = await addRes.json().catch(() => ({}));
    throw new Error(
      errData.error?.message || `シート「${desiredTitle}」の作成に失敗しました`
    );
  }

  const addData = await addRes.json();
  const createdSheetId: number | undefined =
    addData.replies?.[0]?.addSheet?.properties?.sheetId;

  // Write header row to the newly created sheet tab
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
      `'${desiredTitle}'!A1:H1`
    )}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [DEFAULT_HEADERS],
      }),
    }
  );

  return { sheetTitle: desiredTitle, sheetId: createdSheetId };
}

export async function createNewSpreadsheet(
  accessToken: string,
  appTitle: string,
  initialSheetTitle?: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string; sheetTitle: string }> {
  const firstTabTitle = sanitizeSheetTitle(initialSheetTitle || appTitle || '解答一覧');

  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {
        title: `${appTitle || '詰将棋'} 解答一覧`,
      },
      sheets: [
        {
          properties: {
            title: firstTabTitle,
            gridProperties: {
              frozenRowCount: 1,
            },
          },
        },
      ],
    }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(
      errorData.error?.message || '新しいスプレッドシートの作成に失敗しました'
    );
  }

  const data = await res.json();
  const spreadsheetId = data.spreadsheetId;
  const sheetTitle = data.sheets?.[0]?.properties?.title || firstTabTitle;

  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
      `'${sheetTitle}'!A1:H1`
    )}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [DEFAULT_HEADERS],
      }),
    }
  );

  return {
    spreadsheetId,
    spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    sheetTitle,
  };
}

function normalizeNumberStr(str: string): string {
  if (!str) return '';
  return str
    .replace(/[０-９]/g, (s) => String.fromCharCode(s.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9]/g, '');
}

export async function fetchAnswersFromSpreadsheet(
  spreadsheetId: string,
  accessToken?: string | null,
  gid?: string | null,
  targetSheetTitle?: string | null
): Promise<Array<{ problemLabel: string; title: string; movesText: string; sfen: string; rawJson?: string }>> {
  if (!spreadsheetId) return [];

  const desiredSheet = targetSheetTitle ? sanitizeSheetTitle(targetSheetTitle) : null;

  // Try via Google Sheets API if accessToken is available
  if (accessToken) {
    try {
      const info = await getSpreadsheetInfo(accessToken, spreadsheetId);
      let sheetTitle = info.firstSheetTitle || 'シート1';

      if (desiredSheet) {
        if (!info.sheetTitles.includes(desiredSheet)) {
          // This dataset's sheet tab has not been created yet
          return [];
        }
        sheetTitle = desiredSheet;
      }

      const range = `'${sheetTitle}'!A1:H500`;
      const res = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (res.ok) {
        const data = await res.json();
        const rows: any[][] = data.values || [];
        if (rows.length > 1) {
          return rows.slice(1).map(r => ({
            problemLabel: String(r[0] || '').trim(),
            title: String(r[1] || '').trim(),
            movesText: String(r[3] || '').trim(),
            sfen: String(r[4] || '').trim(),
            rawJson: r[7] ? String(r[7]).trim() : undefined,
          })).filter(item => item.movesText || item.rawJson);
        }
        return [];
      }
    } catch (e) {
      console.warn("Sheets API fetch failed, trying public fallback...", e);
    }
  }

  // Try server-side proxy for public/link-shared Google Spreadsheets (avoids browser CORS issues, no login needed)
  try {
    const params = new URLSearchParams({ spreadsheetId });
    if (desiredSheet) {
      params.set('sheet', desiredSheet);
    } else if (gid) {
      params.set('gid', gid);
    }
    const proxyUrl = `/api/spreadsheet-public?${params.toString()}`;
    const res = await fetch(proxyUrl);
    if (res.ok) {
      const data = await res.json();
      if (data?.sheetNotFound) {
        return [];
      }
      if (Array.isArray(data?.rows) && data.rows.length > 0) {
        return data.rows;
      }
    }
  } catch (e) {
    console.warn("Server proxy public spreadsheet fetch failed, trying direct gviz fallback...", e);
  }

  // Direct fallback to Google Spreadsheet public visualization query (works without login if shared with link)
  try {
    let gvizUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:json`;
    if (desiredSheet) {
      gvizUrl += `&sheet=${encodeURIComponent(desiredSheet)}`;
    } else if (gid) {
      gvizUrl += `&gid=${gid}`;
    }
    const res = await fetch(gvizUrl);
    if (res.ok) {
      const text = await res.text();
      if (text.includes('google.visualization.Query.setResponse(')) {
        const jsonStr = text.replace(/^[/*\sO_o]*google\.visualization\.Query\.setResponse\(/, '').replace(/\);?\s*$/, '');
        const parsed = JSON.parse(jsonStr);
        if (parsed.status === 'error') {
          return [];
        }
        const rows = parsed.table?.rows || [];
        return rows.map((r: any) => {
          const c = r.c || [];
          return {
            problemLabel: c[0]?.v != null ? String(c[0].v).trim() : '',
            title: c[1]?.v != null ? String(c[1].v).trim() : '',
            movesText: c[3]?.v != null ? String(c[3].v).trim() : '',
            sfen: c[4]?.v != null ? String(c[4].v).trim() : '',
            rawJson: c[7]?.v != null ? String(c[7].v).trim() : undefined,
          };
        }).filter((item: any) =>
          (item.movesText || item.rawJson) &&
          item.problemLabel !== '問題番号' &&
          item.movesText !== '解答手順'
        );
      }
    }
  } catch (e) {
    console.warn("Could not fetch spreadsheet via public gviz:", e);
  }

  return [];
}

function findMatchingRowIndex(existingRows: string[][], problem: Problem): number {
  const problemNumberLabel = `第${problem.id}問`;
  const targetIdNum = normalizeNumberStr(String(problem.id));
  const targetTitleNum = normalizeNumberStr(problem.title);

  for (let i = 1; i < existingRows.length; i++) {
    const row = existingRows[i];
    const col0 = String(row[0] || '').trim();
    const col1 = String(row[1] || '').trim();

    if (col0 === problemNumberLabel || col1 === problem.title) {
      return i;
    }

    const num0 = normalizeNumberStr(col0);
    const num1 = normalizeNumberStr(col1);

    if (
      (targetIdNum && num0 === targetIdNum) ||
      (targetTitleNum && (num0 === targetTitleNum || num1 === targetTitleNum))
    ) {
      return i;
    }
  }
  return -1;
}

function buildRowValues(
  problem: Problem,
  solutionMoves: Move[],
  userEmail?: string
): { rowData: string[]; movesText: string } {
  const movesArr = formatMovesToJapanese(solutionMoves, problem.initialSfen);
  const movesText = movesArr.join(' ');
  const timestamp = new Date().toLocaleString('ja-JP');
  const user = userEmail || 'Googleユーザー';
  const problemNumberLabel = `第${problem.id}問`;

  const rowData = [
    problemNumberLabel,
    problem.title || problemNumberLabel,
    `${solutionMoves.length}手`,
    movesText,
    problem.initialSfen || '',
    timestamp,
    user,
    JSON.stringify(solutionMoves),
  ];

  return { rowData, movesText };
}

export async function saveAnswerToSpreadsheet(
  accessToken: string,
  spreadsheetId: string,
  problem: Problem,
  solutionMoves: Move[],
  userEmail?: string,
  targetSheetTitle?: string
): Promise<{
  success: boolean;
  rowNumber: number;
  isOverwrite: boolean;
  movesText: string;
  sheetTitle: string;
  sheetId?: number;
}> {
  // 1. Get sheet info and ensure target sheet tab exists
  const info = await getSpreadsheetInfo(accessToken, spreadsheetId);
  const desiredTitle = targetSheetTitle
    ? sanitizeSheetTitle(targetSheetTitle)
    : info.firstSheetTitle;

  const ensured = await ensureSheetExists(accessToken, spreadsheetId, desiredTitle, info);
  const sheetTitle = ensured.sheetTitle;

  // 2. Fetch existing rows
  const readRange = `'${sheetTitle}'!A1:H500`;
  const getRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
      readRange
    )}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!getRes.ok) {
    const errorData = await getRes.json().catch(() => ({}));
    throw new Error(
      errorData.error?.message || 'スプレッドシートの行読み込みに失敗しました'
    );
  }

  const getData = await getRes.json();
  const existingRows: string[][] = getData.values || [];

  // If table is completely empty, write header first
  if (existingRows.length === 0) {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
        `'${sheetTitle}'!A1:H1`
      )}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          values: [DEFAULT_HEADERS],
        }),
      }
    );
    existingRows.push(DEFAULT_HEADERS);
  }

  const { rowData: newRowData, movesText } = buildRowValues(problem, solutionMoves, userEmail);
  const matchRowIndex = findMatchingRowIndex(existingRows, problem);

  if (matchRowIndex !== -1) {
    // OVERWRITE existing row
    const targetRowNumber = matchRowIndex + 1;
    const updateRange = `'${sheetTitle}'!A${targetRowNumber}:H${targetRowNumber}`;

    const updateRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
        updateRange
      )}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          values: [newRowData],
        }),
      }
    );

    if (!updateRes.ok) {
      const err = await updateRes.json().catch(() => ({}));
      throw new Error(
        err.error?.message || `スプレッドシート行${targetRowNumber}への上書きに失敗しました`
      );
    }

    return {
      success: true,
      rowNumber: targetRowNumber,
      isOverwrite: true,
      movesText,
      sheetTitle,
      sheetId: ensured.sheetId,
    };
  } else {
    // Append to sheet
    const appendRange = `'${sheetTitle}'!A:H`;
    const appendRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
        appendRange
      )}:append?valueInputOption=USER_ENTERED`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          values: [newRowData],
        }),
      }
    );

    if (!appendRes.ok) {
      const err = await appendRes.json().catch(() => ({}));
      throw new Error(err.error?.message || 'スプレッドシートへの追記に失敗しました');
    }

    const appendData = await appendRes.json();
    const updatedRange = appendData.updates?.updatedRange || '';
    const matchRow = updatedRange.match(/A(\d+)/);
    const rowNumber = matchRow ? parseInt(matchRow[1], 10) : existingRows.length + 1;

    return {
      success: true,
      rowNumber,
      isOverwrite: false,
      movesText,
      sheetTitle,
      sheetId: ensured.sheetId,
    };
  }
}

export async function batchSaveAnswersToSpreadsheet(
  accessToken: string,
  spreadsheetId: string,
  problems: Problem[],
  userEmail?: string,
  targetSheetTitle?: string
): Promise<{ count: number; sheetTitle: string; sheetId?: number }> {
  const problemsWithSolutions = problems.filter(
    (p) => p.solution && p.solution.length > 0
  );

  if (problemsWithSolutions.length === 0) {
    throw new Error('登録できる解答データがありません。');
  }

  const info = await getSpreadsheetInfo(accessToken, spreadsheetId);
  const desiredTitle = targetSheetTitle
    ? sanitizeSheetTitle(targetSheetTitle)
    : info.firstSheetTitle;

  const ensured = await ensureSheetExists(accessToken, spreadsheetId, desiredTitle, info);
  const sheetTitle = ensured.sheetTitle;

  const readRange = `'${sheetTitle}'!A1:H500`;
  const getRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
      readRange
    )}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!getRes.ok) {
    const errorData = await getRes.json().catch(() => ({}));
    throw new Error(
      errorData.error?.message || 'スプレッドシートの行読み込みに失敗しました'
    );
  }

  const getData = await getRes.json();
  const existingRows: string[][] = getData.values || [];

  const updateData: Array<{ range: string; values: string[][] }> = [];
  const appendRows: string[][] = [];

  if (existingRows.length === 0) {
    updateData.push({
      range: `'${sheetTitle}'!A1:H1`,
      values: [DEFAULT_HEADERS],
    });
    existingRows.push(DEFAULT_HEADERS);
  }

  for (const prob of problemsWithSolutions) {
    const { rowData } = buildRowValues(prob, prob.solution!, userEmail);
    const matchIdx = findMatchingRowIndex(existingRows, prob);
    if (matchIdx !== -1) {
      const targetRowNumber = matchIdx + 1;
      updateData.push({
        range: `'${sheetTitle}'!A${targetRowNumber}:H${targetRowNumber}`,
        values: [rowData],
      });
      existingRows[matchIdx] = rowData;
    } else {
      appendRows.push(rowData);
      existingRows.push(rowData);
    }
  }

  if (updateData.length > 0) {
    const batchRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          valueInputOption: 'USER_ENTERED',
          data: updateData,
        }),
      }
    );
    if (!batchRes.ok) {
      const err = await batchRes.json().catch(() => ({}));
      throw new Error(err.error?.message || 'スプレッドシートへの一括上書きに失敗しました');
    }
  }

  if (appendRows.length > 0) {
    const appendRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
        `'${sheetTitle}'!A:H`
      )}:append?valueInputOption=USER_ENTERED`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          values: appendRows,
        }),
      }
    );
    if (!appendRes.ok) {
      const err = await appendRes.json().catch(() => ({}));
      throw new Error(err.error?.message || 'スプレッドシートへの一括追記に失敗しました');
    }
  }

  return {
    count: problemsWithSolutions.length,
    sheetTitle,
    sheetId: ensured.sheetId,
  };
}
