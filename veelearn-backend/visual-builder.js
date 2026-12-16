'use strict';

/**
 * DeepSeek visual builder. Haiku asks for a visual in plain teaching language;
 * DeepSeek writes one complete, self-contained, responsive HTML document and
 * submits it with submit_visual. The result is validated (no network, no
 * frames/forms/storage/eval, no answer leaks on unanswered cards) and then
 * rendered inside a sandboxed iframe with a strict CSP.
 */

const llmRaw = require('./llm-raw');
const { partialJsonStringField } = require('./vee-tools');

const DEFAULT_VISUAL_MODEL = 'deepseek/deepseek-v4.1-flash-1214';
const VISUAL_MODEL = process.env.VEELEARN_VISUAL_MODEL || DEFAULT_VISUAL_MODEL;
const VISUAL_MAX_TOKENS = Math.max(8000, Number(process.env.VEELEARN_VISUAL_MAX_TOKENS) || 32000);
const SUBMIT_VISUAL_TOOL_NAME = 'submit_visual';

const SUBMIT_VISUAL_TOOL = {
    type: 'function',
    function: {
        name: SUBMIT_VISUAL_TOOL_NAME,
        description:
            'Submit the finished visual as ONE complete self-contained HTML document. Inline all CSS and JavaScript, draw shapes with inline SVG, canvas or CSS, and use no external URLs, fonts, images, scripts, frames, forms, network calls, browser storage or eval.',
        parameters: {
            type: 'object',
            properties: {
                html: {
                    type: 'string',
                    description: 'A complete HTML document starting with <!doctype html> and containing everything inline.'
                },
                title: { type: 'string', description: 'Short title for the visual (80 chars max).' },
                alt: { type: 'string', description: 'One-sentence accessible description of what the visual shows.' }
            },
            required: ['html', 'title', 'alt']
        }
    }
};

const DESIGN_RULES = `DESIGN AND BUILD RULES (impeccable quality bar — follow all of them)
- Make it feel deliberately designed for Veelearn: warm paper background (#fff8f1 or a soft warm tint inside the visual), orange accent (#ea580c), dark warm ink (#1a1a1a), white cards with soft borders. Use the system font stack; never load web fonts. No emojis, no emoji icons, no ASCII art diagrams.
- Clear hierarchy: a short title or key idea inside the visual, one primary focus, generous spacing, readable labels (at least 13px, 14–16px for controls). Avoid clutter, generic dashboard cards, and "template" layouts. Make the teaching idea the hero.
- Useful, purposeful motion only, and respect prefers-reduced-motion: @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; } }.
- Responsive on desktop AND mobile: fluid widths (max-width:100%), no fixed widths wider than the viewport, no horizontal scrolling. Below 600px stack controls/panels, keep labels readable, wrap text. Buttons and sliders must be comfortable touch targets (at least 44px tall on mobile). Never hover-only controls: also use click/tap/focus. Make sure the visual fits the requested height on desktop (scroll inside the visual is allowed only if truly needed on narrow phones).
- Keyboard and accessibility: every control is a real <button>/<input>/<select> with a visible :focus-visible outline; use aria-labels where text is not visible; SVGs get role="img" and aria-label, decorative parts aria-hidden="true"; text contrast is at least 4.5:1. Announce dynamic results in a small aria-live="polite" region when useful.
- Use only inline CSS and inline JavaScript, inline SVG, CSS shapes, and canvas if needed. NO external scripts, stylesheets, fonts, images, iframes, videos, audio, links that navigate, forms, or network requests of any kind. Do not use fetch, XMLHttpRequest, WebSocket, EventSource, localStorage, sessionStorage, indexedDB, cookies, eval, new Function, or setTimeout with strings. Never access window.top, window.parent, window.opener, top, parent or opener.
- The document renders inside a sandboxed iframe that posts its height to the parent. Do not add extra auto-resize code. The parent frame sets the width, so design for ~W×H desktop pixels and fluid smaller screens.`;

function cleanForPrompt(value, max = 5000) {
    return String(value == null ? '' : value)
        .replace(/\r\n/g, '\n')
        .trim()
        .slice(0, max);
}

function buildVisualMessages(spec = {}) {
    const width = Number(spec.width) || 600;
    const height = Number(spec.height) || 360;
    const kind = spec.kind || 'interactive';
    const title = spec.title || 'Learning visual';
    const alt = spec.alt || title;
    const brief = cleanForPrompt(spec.brief, 4000);
    const context = cleanForPrompt(spec.context, 6000);
    const leaks = spec.leaksAnswer === true;

    const user = `BUILD THIS VISUAL
Kind: ${kind}
Title: ${title}
Requested desktop frame: ${width} x ${height} CSS pixels (the frame will clamp width to the viewport)
Accessible description: ${alt}

BRIEF FROM VEE (Haiku)
${brief || '(no extra brief)'}

CONTEXT FROM THE LESSON / CARD
${context || '(none supplied)'}

${leaks ? 'ANSWER WITHHOLDING: The learner has NOT answered this card yet. Never show, compute, label, name or highlight the final answer, the correct option, or the value of the unknown. Show the setup, the quantities and a neutral playground only. If the brief asks to display the answer, omit that part.' : 'The learner is reviewing this idea, so the visual may show the complete idea and worked reasoning clearly.'}

DELIVERABLE
Call ${SUBMIT_VISUAL_TOOL_NAME} with the complete HTML, title and alt. The visual must be a working teaching tool, not a static mockup, when the brief asks for a simulation or interaction. Start the HTML with <!doctype html> and make it self-contained.

${DESIGN_RULES}`;

    return [
        {
            role: 'system',
            content:
                'You are the Veelearn visual builder. You turn a teaching brief into one polished, responsive, self-contained interactive or diagram using a single HTML document. You write no lesson prose outside the visual. You must finish by calling submit_visual; plain assistant text is ignored.'
        },
        { role: 'user', content: user }
    ];
}

function normalizeHtml(html) {
    return String(html == null ? '' : html)
        .replace(/^\uFEFF/, '')
        .trim();
}

function stripForStaticCheck(html) {
    // Collapse HTML/CSS comments so commented-out snippets do not cause false
    // positives. Do NOT strip JS `//` comments: a URL hidden after `//` inside
    // a string must stay visible to the external-URL check.
    return String(html || '')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Network, embedding and escape-hatch rules. Returns human-readable errors. */
function validateVisualHtml(html) {
    const errors = [];
    const source = normalizeHtml(html);
    if (!source) return ['HTML is empty.'];
    if (!/^<!doctype\s+html/i.test(source) && !/^<html[\s>]/i.test(source)) {
        errors.push('HTML must be a complete document starting with <!doctype html>.');
    }
    if (!/<\/html>\s*$/i.test(source)) errors.push('HTML must be a complete document ending with </html>.');
    if (source.length > 280000) errors.push('HTML is too large (max 280 KB).');

    const text = stripForStaticCheck(source);

    const forbidden = [
        [/\bfetch\s*\(/i, 'fetch() is not allowed inside the visual'],
        [/\bXMLHttpRequest\b/i, 'XMLHttpRequest is not allowed'],
        [/\bWebSocket\b/i, 'WebSocket is not allowed'],
        [/\bEventSource\b/i, 'EventSource is not allowed'],
        [/\bsendBeacon\b/i, 'navigator.sendBeacon is not allowed'],
        [/<\s*(iframe|frame|frameset|object|embed|portal)\b/i, 'iframes, frames, objects and embeds are not allowed'],
        [/<\s*(form|base)\b/i, 'forms and base tags are not allowed'],
        [/\b(localStorage|sessionStorage|indexedDB)\b/i, 'browser storage is not allowed'],
        [/\bdocument\.cookie\b/i, 'cookies are not allowed'],
        [/\beval\s*\(/, 'eval() is not allowed'],
        [/\bnew\s+Function\b/i, 'new Function is not allowed'],
        [/\bset(Timeout|Interval)\s*\(\s*['"`]/i, 'string timers are not allowed'],
        [/\b(?:window\.)?(?:top|parent|opener)\s*(?:\.\s*(?:postMessage|location|document|frames|closed|opener|self|name|focus|blur|close|open|history|navigator|localStorage|sessionStorage)\b|\[)/i, 'top/parent/opener access is not allowed'],
        [/window\s*\[\s*['"](?:top|parent|opener)['"]\s*\]/i, 'top/parent/opener access is not allowed'],
        [/\b(?:window\.|document\.)?location\s*\.\s*(?:assign|replace|reload|href|open)\b/i, 'navigation/location changes are not allowed'],
        [/\b(?:window|document|self|globalThis)\.location\s*=(?!=)/i, 'navigation/location changes are not allowed'],
        [/(?<![\w$.])location\s*=(?!=)/i, 'navigation/location changes are not allowed'],
        [/\b(?:window|document|self|globalThis)\s*\[\s*['"`](?:location|top|parent|opener)['"`]\s*\]/i, 'top/parent/opener/location bracket access is not allowed'],
        [/\bwindow\.open\s*\(/i, 'window.open is not allowed'],
        [/javascript\s*:/i, 'javascript: URLs are not allowed'],
        [/<meta[^>]+http-equiv\s*=\s*["']?refresh/i, 'meta refresh is not allowed']
    ];
    for (const [re, message] of forbidden) {
        if (re.test(text)) errors.push(message);
    }

    // External resources: src/href/action attributes, CSS url(), @import, and
    // protocol-relative URLs. cite/xmlns are harmless.
    // Quoted and unquoted attributes are both checked: <a href=https://...>
    // must not slip past a quote-only regex.
    const attrRe =
        /\b(src|href|xlink:href|srcset|poster|background|action|formaction|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
    let m;
    while ((m = attrRe.exec(source))) {
        const attr = m[1].toLowerCase();
        const value = (m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] || '').trim();
        if (attr === 'href' || attr === 'xlink:href') {
            if (!value || /^#/.test(value)) continue;
            errors.push('Links (href) other than # are not allowed');
            continue;
        }
        if (attr === 'src') {
            // Inline images only. A relative or external script/image/font would
            // be blocked by the CSP anyway; rejecting it here tells the builder
            // to fix the document instead of shipping a broken visual.
            if (/^data:image\//i.test(value)) continue;
            errors.push(`External or non-inline resource in src attribute: ${value.slice(0, 80)}`);
            continue;
        }
        if (attr === 'srcset' || attr === 'poster' || attr === 'background' || attr === 'action' || attr === 'formaction') {
            if (!value) continue;
            errors.push(`${attr} is not allowed inside the visual`);
            continue;
        }
        if (/^(https?:)?\/\//i.test(value) || /^(blob:|filesystem:|about:)/i.test(value)) {
            errors.push(`External or embedded resource in ${attr} attribute: ${value.slice(0, 80)}`);
        }
    }
    const cssUrl = /url\s*\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
    while ((m = cssUrl.exec(source))) {
        const value = (m[2] || '').trim();
        if (!value) continue;
        if (/^data:/i.test(value) || /^#/.test(value)) continue;
        errors.push(`External or non-data url() is not allowed: ${value.slice(0, 80)}`);
    }
    if (/@import\b/i.test(source)) errors.push('CSS @import is not allowed');

    // Event handlers with network/escape calls are caught above; keep the
    // generic network protocol check for protocol-relative strings in JS.
    // Only exact quoted XML namespace URIs (inline SVG/MathML identifiers,
    // never fetch targets) are exempt. Do not strip prefixes or xmlns-looking
    // assignments: https://www.w3.org/1999/xlink@evil.example is a real URL.
    const urlText = text.replace(
        /(["'`])https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml|1998\/Math\/MathML|XML\/1998\/namespace|2000\/xmlns\/)\1/gi,
        '$1$1'
    );
    if (/(["'`])\s*(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(urlText)) {
        errors.push('External URLs are not allowed inside the visual');
    }
    return [...new Set(errors)];
}

function leaksAnswer(html, card) {
    if (!card) return false;
    const answer = String(card.answer == null ? '' : card.answer).trim();
    if (!answer) return false;
    // Check rendered text AND inline script/style text: a visual that computes
    // and writes the answer through JS would otherwise slip past a static text
    // check. (Scripts are kept on purpose here.)
    const source = normalizeHtml(html);
    const attrText = (source.match(/\b(?:alt|aria-label|title|value|placeholder|data-[a-z0-9_-]+)\s*=\s*(?:"[^"]*"|'[^']*')/gi) || []).join(' ');
    const plain = (
        source
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' $& ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/\s+/g, ' ') +
        ' ' +
        attrText
    )
        .replace(/\s+/g, ' ')
        .trim();

    // An element statically tagged as the correct/right answer (class/id) or
    // code that hides/changes the page location is a leak/escape signal.
    const classRe = /\b(?:class|id)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let cm;
    while ((cm = classRe.exec(source))) {
        const tokens = String(cm[1] || cm[2] || '').split(/\s+/);
        if (tokens.some((t) => /(?:^|[-_])(?:correct|is-correct|right-answer|answer-key|correct-answer|right-option|is-right)(?:$|[-_])/i.test(t))) {
            return true;
        }
    }
    // Computed/obfuscated strings cannot be trusted to stay neutral on a card.
    if (/\b(?:String\.)?fromCharCode\s*\(|\batob\s*\(/i.test(source)) return true;

    const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A single letter option key ("A") is only a leak when labelled as the answer.
    // Listing "option B" as one of the choices is not a leak; calling B correct is.
    if (/^[a-z]$/i.test(answer)) {
        const labelled = new RegExp(
            `(?:correct|right)\\s+(?:answer|option|choice|one)?\\s*(?:is\\s+)?[=:]?\\s*['"]?${escaped}['"]?\\b` +
                `|(?:answer|solution|key)\\s*(?:is\\s+|[=:]|\\u2192|\\u21d2)?\\s*['"]?${escaped}['"]?\\b` +
                `|\\b${escaped}\\b\\s*(?:is\\s+)?(?:the\\s+)?(?:correct|right)\\b`,
            'i'
        );
        return labelled.test(plain);
    }
    // Longer written answers (an expression, a phrase) must not appear at all.
    // Short numeric answers are only a leak when labelled as the answer, since
    // the number itself is often an input the visual needs to show. Formulas
    // with an operator (x = 6, a > b) are checked everywhere.
    const compact = (s) => s.replace(/\s+/g, '').toLowerCase();
    const needle = compact(answer);
    if (plain.length <= 120000 && (needle.length > 3 || /[=<>^+\-*/]/.test(needle)) && compact(plain).includes(needle)) return true;
    return new RegExp(`(?:answer|correct|solution)\\s*(?:is|=|:|\\u2192|\\u21d2)?\\s*['"]?${escaped}`, 'i').test(plain);
}

async function repairPrompt(errors, html) {
    return [
        {
            role: 'user',
            content: `Your submitted visual failed validation. Fix every issue and call ${SUBMIT_VISUAL_TOOL_NAME} again with the complete corrected HTML.
ISSUES:
${errors.map((e) => `- ${e}`).join('\n')}

Current submission (truncated for reference if needed):
${String(html || '').slice(0, 12000)}`
        }
    ];
}

/**
 * Run the DeepSeek builder for one visual spec. Returns
 * `{ ok: true, html, title, alt, model }` or `{ ok: false, error, attempts }`.
 */
async function buildVisual(spec = {}, options = {}) {
    const log = options.log || { info() {}, warn() {} };
    const model = options.model || VISUAL_MODEL;
    const maxTokens = options.maxTokens || VISUAL_MAX_TOKENS;
    const maxRepairs = Number.isFinite(Number(options.maxRepairs)) ? Number(options.maxRepairs) : 2;
    const streamChat = options.streamChat || llmRaw.streamChat;
    const messages = buildVisualMessages(spec);
    const convo = messages.slice();
    let attempts = 0;
    let lastErrors = ['The builder did not submit a visual.'];

    for (let turn = 0; turn <= maxRepairs; turn += 1) {
        attempts += 1;
        let finalHtml = '';
        let lengthCut = false;
        let submitted = null;
        let sawTool = false;

        try {
            const res = await streamChat({
                messages: convo,
                model,
                fallbackModels: options.fallbackModels || [],
                tools: [SUBMIT_VISUAL_TOOL],
                toolChoice: { type: 'function', function: { name: SUBMIT_VISUAL_TOOL_NAME } },
                temperature: 0.35,
                maxTokens,
                timeoutMs: Math.max(30000, Number(options.timeoutMs) || 150000),
                reasoning: { effort: 'none' },
                onContentDelta: () => {},
                onToolCallDelta: (ev) => {
                    if (!ev || !/^submit_visual\b/.test(String(ev.name || ''))) return;
                    const partial = partialJsonStringField(ev.argumentsSoFar, 'html');
                    if (partial.length >= finalHtml.length) finalHtml = partial;
                }
            });

            if (res.content) convo.push({ role: 'assistant', content: res.content });
            const calls = Array.isArray(res.toolCalls) ? res.toolCalls : [];
            for (const call of calls) {
                if (call.name !== SUBMIT_VISUAL_TOOL_NAME) continue;
                sawTool = true;
                let args;
                try {
                    args = JSON.parse(call.arguments || '{}');
                } catch (_) {
                    args = null;
                }
                if (!args || typeof args !== 'object') {
                    lastErrors = ['submit_visual arguments were not valid JSON.'];
                    continue;
                }
                const html = normalizeHtml(args.html);
                const title = String(args.title || spec.title || 'Learning visual').slice(0, 80);
                const alt = String(args.alt || spec.alt || title).slice(0, 300);
                const errors = validateVisualHtml(html);
                const card = spec.card || (spec.cardAnswer ? { answer: spec.cardAnswer } : null);
                if (spec.leaksAnswer && leaksAnswer(html, card)) {
                    errors.push('The visual reveals the answer to an unanswered card. Remove the final answer, correct option and solved value; keep the setup and controls neutral.');
                }
                if (errors.length) {
                    lastErrors = errors;
                    finalHtml = html;
                    continue;
                }
                submitted = { html, title, alt };
                break;
            }

            if (submitted) {
                return {
                    ok: true,
                    html: submitted.html,
                    title: submitted.title,
                    alt: submitted.alt,
                    model,
                    attempts
                };
            }
            if (!sawTool) {
                lengthCut = res.finishReason === 'length';
                if (finalHtml && lengthCut) {
                    // The html argument was still streaming when the output
                    // budget ran out. One continuation turn asks the builder to
                    // finish the document instead of throwing the work away.
                    convo.push({
                        role: 'user',
                        content:
                            'Your output was cut off by the length limit before submit_visual could finish. Partial HTML so far (truncated):\n' +
                            finalHtml.slice(0, 60000) +
                            '\n\nContinue and complete the full self-contained HTML document, then call submit_visual once with the complete final HTML.'
                    });
                    continue;
                }
                lastErrors = ['The builder replied without calling submit_visual.'];
            } else if (lengthCut) {
                convo.push({
                    role: 'user',
                    content:
                        'Your HTML was cut off by the output length limit. Partial HTML so far (truncated):\n' +
                        (finalHtml || '').slice(0, 60000) +
                        '\n\nFinish the remaining part and call submit_visual again with the complete final HTML.'
                });
                continue;
            }
        } catch (e) {
            lastErrors = [e && e.message ? e.message : 'The visual builder request failed.'];
            if (log && log.warn) log.warn(`[visual-builder] attempt ${attempts} failed: ${lastErrors[0]}`);
        }

        // Ask for a repair with the validator's concrete errors.
        const next = await repairPrompt(lastErrors, finalHtml);
        if (turn === 0) {
            // On the first repair keep the original instructions so the
            // builder remembers its design contract.
            convo.push({ role: 'user', content: finalHtml ? next[0].content : `Validation failed: ${lastErrors.join('; ')}. Call submit_visual with a complete valid HTML document.` });
        } else {
            convo.push(next[0]);
        }
    }

    return { ok: false, error: lastErrors.join('; ') || 'The visual builder failed.', attempts, model };
}

module.exports = {
    DEFAULT_VISUAL_MODEL,
    VISUAL_MODEL,
    VISUAL_MAX_TOKENS,
    SUBMIT_VISUAL_TOOL,
    SUBMIT_VISUAL_TOOL_NAME,
    DESIGN_RULES,
    buildVisualMessages,
    validateVisualHtml,
    leaksAnswer,
    buildVisual
};
