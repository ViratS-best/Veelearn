'use strict';

/**
 * The tools Vee (Haiku) calls while teaching. Learner-visible words and
 * pictures leave the model only through these tools, never as raw assistant
 * text and never as model-written diagram/canvas code.
 */

const WRITE_BLOCK_TOOL = {
    type: 'function',
    function: {
        name: 'write_block',
        description:
            'Inject one learner-visible block of writing into the lesson or answer, in order. Use this for every heading, paragraph, equation, table, worked example and check. Supports Markdown, $...$ and $$...$$ LaTeX, and the lesson check format (### Check 1 / options / Answer: B / Solution:). Never put diagram/canvas/HTML code here.',
        parameters: {
            type: 'object',
            properties: {
                markdown: {
                    type: 'string',
                    description: 'The complete Markdown block for the learner. Keep each call to one coherent block (a paragraph, a heading with its explanation, a worked example, or one check).'
                },
                mode: {
                    type: 'string',
                    enum: ['append', 'replace'],
                    description: 'append (default) adds the block at the current end of the writing. replace updates an existing block and needs its id.'
                },
                id: {
                    type: 'string',
                    description: 'Existing block id to replace. Omit for append.'
                }
            },
            required: ['markdown']
        }
    }
};

const REQUEST_VISUAL_TOOL = {
    type: 'function',
    function: {
        name: 'request_visual',
        description:
            'Create a loading placeholder for a learning visual and hand it to a separate DeepSeek visual builder agent, which makes a responsive interactive/diagram in the background while you keep writing. Returns immediately with a visual id. Use this whenever a picture, graph, simulation or interactive makes the idea clearer. Never write diagram JSON, canvas code or HTML yourself.',
        parameters: {
            type: 'object',
            properties: {
                kind: {
                    type: 'string',
                    enum: ['diagram', 'simulation', 'interactive', 'graph', 'chart'],
                    description: 'What kind of visual the builder should make.'
                },
                title: {
                    type: 'string',
                    description: 'Short title shown on the loading placeholder and frame (at most 80 characters).'
                },
                brief: {
                    type: 'string',
                    description: 'Detailed creative and teaching brief for the visual builder: the exact idea, the values, what the learner should control and observe, common misconception to make visible, and what must NOT be revealed.'
                },
                width: {
                    type: 'integer',
                    description: 'Desktop width in CSS pixels, 280 to 920. Small diagram ~480; simulation ~720; wide simulation ~820.'
                },
                height: {
                    type: 'integer',
                    description: 'Desktop height in CSS pixels, 200 to 760. Small diagram ~300; simulation ~440; tall simulation ~560.'
                },
                where: {
                    type: 'string',
                    enum: ['here', 'after_block'],
                    description: 'here inserts the placeholder at this point in the writing. after_block inserts it directly after an earlier block id.'
                },
                after_block_id: {
                    type: 'string',
                    description: 'The earlier block id when where is after_block.'
                },
                alt: {
                    type: 'string',
                    description: 'Optional one-sentence accessible description of what the visual shows.'
                }
            },
            required: ['kind', 'title', 'brief', 'width', 'height', 'where']
        }
    }
};

const TOOLS = [WRITE_BLOCK_TOOL, REQUEST_VISUAL_TOOL];

const VISUAL_KINDS = ['diagram', 'simulation', 'interactive', 'graph', 'chart'];
const MAX_BLOCKS = 40;
const MAX_BLOCK_CHARS = 24000;

const TOOL_GUIDE = `HOW YOUR WORDS AND PICTURES REACH THE LEARNER
- You do not write lesson text directly in your reply. Every learner-visible word, heading, equation, table, worked example and check goes through the write_block tool. Your plain reply text and private reasoning are never shown.
- Never write diagrams, canvas code, HTML, SVG, fenced diagram blocks or JSON pictures yourself. Whenever a picture, number line, graph, diagram, simulation or interactive would make the idea clearer, call request_visual with kind, title, a detailed brief, desktop width and height, and where ("here" or "after_block").
- request_visual returns as soon as a loading placeholder is placed. Do NOT wait for the visual and do not describe the tool or the loading screen; continue teaching with write_block while a separate builder agent makes the visual. Refer to the figure naturally when useful ("The number line below shows...").
- Pick the size for the teaching job: a small diagram about 480×300; a graph or compact interactive about 560×360; a full simulation about 720×440; a tall simulation about 720×560. The placeholder is placed at that desktop size and adapts to phones automatically.
- A lesson must request 1 to 3 visuals. An Ask Vee answer may request 0 or 1, and must request one if the learner asks to draw, sketch, plot, show, simulate or visualize something.
- In a visual brief say what to draw, which values and controls to show, what to let the learner change and observe, and the misconception it should reveal. For a practice card the learner has not answered, say plainly that the visual must NOT show or label the correct option or final answer. Never ask the builder to reveal the answer.
- Keep writing in coherent blocks: a heading with its explanation, a worked example, or one check per write_block call. Do not split a table, list or check across calls. Use $...$ for inline math and $$...$$ for display math. Never use emojis or ASCII art.`;

function clampText(value, max) {
    const text = String(value == null ? '' : value)
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) return '';
    return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trim()}…`;
}

function parseArgs(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    try {
        const obj = JSON.parse(text);
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
    } catch (_) {
        return null;
    }
}

function cleanWriteArgs(args, { existingIds } = {}) {
    const data = typeof args === 'string' ? parseArgs(args) : args;
    if (!data || typeof data !== 'object') return { error: 'write_block needs a JSON object with a markdown string.' };
    let markdown = String(data.markdown == null ? '' : data.markdown).replace(/\r\n/g, '\n').trim();
    if (!markdown) return { error: 'write_block markdown is empty.' };
    if (markdown.length > MAX_BLOCK_CHARS) {
        return { error: `write_block markdown is too long (${markdown.length} chars). Split it into smaller blocks.` };
    }
    const mode = String(data.mode || 'append').trim().toLowerCase() === 'replace' ? 'replace' : 'append';
    const id = String(data.id || '').trim();
    if (mode === 'replace') {
        if (!/^[a-z0-9_-]{1,48}$/i.test(id)) return { error: 'write_block replace needs a valid existing block id.' };
        if (existingIds && !existingIds.has(id)) return { error: `Block ${id} does not exist. Append it instead, or use an existing id.` };
    }
    return { markdown, mode, id: mode === 'replace' ? id : '' };
}

function cleanVisualArgs(args) {
    const data = typeof args === 'string' ? parseArgs(args) : args;
    if (!data || typeof data !== 'object') return { error: 'request_visual needs a JSON object.' };
    const rawKind = String(data.kind || '').trim().toLowerCase();
    const kind = VISUAL_KINDS.includes(rawKind) ? rawKind : 'interactive';
    const title = clampText(data.title, 80) || 'Interactive visual';
    const brief = String(data.brief == null ? '' : data.brief).replace(/\r\n/g, '\n').trim();
    if (brief.length < 12) return { error: 'request_visual brief is too short. Describe the visual, its values, controls and what not to reveal.' };
    if (brief.length > 4000) return { error: 'request_visual brief is too long (max 4000 chars).' };
    const rawW = Math.round(Number(data.width));
    const rawH = Math.round(Number(data.height));
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
        return { error: 'request_visual needs numeric width and height in CSS pixels.' };
    }
    const width = Math.min(920, Math.max(280, Math.round(rawW / 10) * 10 || 480));
    const height = Math.min(760, Math.max(200, Math.round(rawH / 10) * 10 || 320));
    const where = String(data.where || 'here').trim().toLowerCase() === 'after_block' ? 'after_block' : 'here';
    const afterBlockId = String(data.after_block_id || '').trim();
    if (where === 'after_block' && !/^[a-z0-9_-]{1,48}$/i.test(afterBlockId)) {
        return { error: 'request_visual with where=after_block needs a valid after_block_id.' };
    }
    return {
        kind,
        title,
        brief,
        width,
        height,
        where,
        afterBlockId: where === 'after_block' ? afterBlockId : '',
        alt: clampText(data.alt || title, 300)
    };
}

/**
 * Extract the currently-streaming string value of a JSON field, so Haiku's
 * write_block text can appear while its tool arguments are still arriving.
 * Incomplete escapes are held back until the next delta.
 */
function partialJsonStringField(raw, key = 'markdown') {
    const text = String(raw || '');
    const re = new RegExp(`"${String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"`);
    const hit = re.exec(text);
    if (!hit) return '';
    let i = hit.index + hit[0].length;
    let out = '';
    while (i < text.length) {
        const ch = text[i];
        if (ch === '"') break;
        if (ch !== '\\') {
            out += ch;
            i += 1;
            continue;
        }
        if (i + 1 >= text.length) break;
        const next = text[i + 1];
        if (next === 'u') {
            if (i + 6 > text.length) break;
            const hex = text.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
            out += String.fromCharCode(parseInt(hex, 16));
            i += 6;
            continue;
        }
        const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (Object.prototype.hasOwnProperty.call(escapes, next)) {
            out += escapes[next];
            i += 2;
            continue;
        }
        // An escape we do not know yet: stop before it so the next delta can
        // complete it instead of printing a broken sequence.
        break;
    }
    return out;
}

function blocksToMarkdown(blocks) {
    return (Array.isArray(blocks) ? blocks : [])
        .map((block) => {
            if (!block) return '';
            if (block.type === 'visual') return `> Interactive ${block.kind || 'visual'}: ${block.title || 'Visual'}`;
            return String(block.markdown || '').trim();
        })
        .filter(Boolean)
        .join('\n\n')
        .trim();
}

function blocksFromText(text) {
    const md = String(text || '').trim();
    if (!md) return [];
    return [{ id: 'b1', type: 'markdown', markdown: md }];
}

module.exports = {
    TOOLS,
    WRITE_BLOCK_TOOL,
    REQUEST_VISUAL_TOOL,
    TOOL_GUIDE,
    VISUAL_KINDS,
    MAX_BLOCKS,
    MAX_BLOCK_CHARS,
    clampText,
    parseArgs,
    cleanWriteArgs,
    cleanVisualArgs,
    partialJsonStringField,
    blocksToMarkdown,
    blocksFromText
};
