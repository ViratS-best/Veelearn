/**
 * Study coach: OpenRouter-backed chat with Socratic constraints,
 * validated course recommendations, and declarative widgetSpecs.
 */

const gradeGate = require('./grade-gate');
const courseQuality = require('./course-quality');

const WIDGET_PRESETS = new Set([
    'function_plot',
    'desmos_graph',
    'geometry_board',
    'coordinate_plane',
    'number_line',
    'unit_circle',
    'triangle_lab',
    'area_shade',
    'parametric_plot',
    'inequality_region',
    'transformation_lab',
    'counting_grid',
    'spinning_box',
    'orbit_mesh',
    'scene3d',
    'particles2d',
    'fusion_dt',
    'projectile',
    'gravity_orbit',
    'pendulum',
    'spring_mass',
    'collision_1d',
    'wave_1d'
]);

const PRESET_ALIASES = {
    spinning_cube: 'spinning_box',
    rotating_cube: 'spinning_box',
    cube: 'spinning_box',
    cube_simulator: 'spinning_box',
    '3d_cube': 'spinning_box',
    box: 'spinning_box',
    desmos: 'desmos_graph',
    graph: 'desmos_graph',
    plot: 'function_plot',
    function: 'function_plot',
    quadratic: 'function_plot',
    parabola: 'function_plot',
    geometry: 'geometry_board',
    geo: 'geometry_board',
    fusion: 'fusion_dt',
    nuclear_fusion: 'fusion_dt',
    particles: 'particles2d',
    orbit: 'gravity_orbit',
    wave: 'wave_1d',
    spring: 'spring_mass',
    collision: 'collision_1d'
};

function normalizePreset(name) {
    const raw = String(name || '').trim();
    if (WIDGET_PRESETS.has(raw)) return raw;
    const key = raw.toLowerCase().replace(/[\s-]+/g, '_');
    if (WIDGET_PRESETS.has(key)) return key;
    if (PRESET_ALIASES[key]) return PRESET_ALIASES[key];
    return '';
}

const VIEW_TYPES = new Set([
    'function',
    'geometry',
    'desmos',
    'scene3d',
    'sim3d',
    'particles2d',
    'canvas2d'
]);

const INPUT_TYPES = new Set(['slider', 'select', 'toggle', 'button', 'number']);
const OUTPUT_TYPES = new Set(['stat', 'sparkline', 'text']);

const SOCRATIC_SYSTEM = `You are a study coach for Veelearn. Your job is to help students learn using real courses on this platform, not to do their work for them.

Rules (strict):
- Never give final numeric answers, final multiple-choice answers, or copy-paste solutions.
- Never provide complete code that solves an assignment; at most a tiny illustrative snippet with placeholders, or describe the algorithm in words.
- Give at most ONE clear next step: a question to ask themselves, a hint about which concept to review, or how to set up the problem.
- If they demand the answer, briefly refuse and offer a learning step instead.
- Keep text concise (under 180 words unless they ask for more detail on the method). Widget JSON does not count toward that limit.
- Match their level. If they say they are in grades 1–3 / elementary / don't know basic math, do NOT suggest algebra, competition math, Mathcounts, AMC, or advanced topics. Prefer AVAILABLE_COURSES whose grade_level and title/description match their request.
- NEVER invent course titles. Only recommend outlines that appear in AVAILABLE_COURSES. If the list is empty, say so and coach without naming fake courses.
- The learner's LATEST message is the request. Earlier turns are background only: if the latest message names a different topic, subject, exam or course than the conversation was about, the new one wins outright. Never answer the earlier topic, and never say "you said you wanted X" unless the latest message says it too.
- Write only what you say to the learner. Never write notes to yourself, a plan, an analysis, or lines like "The user wants...", "We need...", "I should recommend...", "AVAILABLE_COURSES from...". The first line of the reply is the first sentence the learner reads.
- Use LaTeX with $...$ or $$...$$ for math in your prose.

Outline recommendations (required when relevant):
- AVAILABLE_COURSES contains outlines only: every entry is a complete map with units, skills and questions. Never talk about a bare course or a course body; recommend these maps, and call them outlines or maps rather than courses.
- When the learner asks for something to learn, says what they want to learn, mentions a grade/level, or is clearly looking for where to start, you MUST recommend 1–3 outlines from AVAILABLE_COURSES (or 1 if only one fits).
- Fit the prompt FIRST. Then use SIZE: each line lists its units and question count. A quick ask, a single topic or a short attention span gets a shorter map; "the whole course", an exam, or a semester gets the longer map with more questions. Never recommend a more-liked off-topic outline (e.g. not Algebra or Mathcounts for "1st grade math").
- AVAILABLE_COURSES holds standalone outlines only: it never contains a Master Course or a unit that belongs to one. Never name a Master Course and never offer to enroll anyone; the learner practices the outline with you instead.
- Never recommend a placeholder. A title like "Outline Test 1794761977545", "test", "a" or an empty draft is not a course; the list is filtered for this, but if one slips through, do not name it.
- Always end those turns with a new line exactly:
VEELEARN_RECOMMEND_JSON:
followed by a single JSON array like [{"courseId":123,"title":"Exact title from list","reason":"one short sentence"}].
- Use only courseIds from AVAILABLE_COURSES. If nothing fits, omit VEELEARN_RECOMMEND_JSON and say nothing in the catalog matches yet.

Interactive visualizations (your judgment):
- Include a widgetSpec when a visual genuinely helps the learner understand this specific problem — a figure, graph, or simulation that shows the relationship. Not every answer needs one; a clean text explanation is the right answer when a picture would not add anything.
- If the learner explicitly asks to visualize, graph, plot, draw, or simulate something, that is a good place for a widget.
- Never invent fake course names instead of a figure when a figure is what they asked for.
- After your coaching text, emit exactly:
VEELEARN_WIDGET_JSON:
followed by a JSON array of widgetSpec objects.
- Each widgetSpec shape:
  {"id":"string","title":"string","objective":"string","view":{"type":"desmos|function|geometry|sim3d|scene3d|particles2d|canvas2d","width":520,"height":320},"state":{},"inputs":[{"key":"k","type":"slider|select|toggle|button|number","label":"...","min":0,"max":10,"step":0.1,"options":["a"]}],"outputs":[{"key":"k","type":"stat|sparkline|text","label":"..."}],"behavior":{"preset":"PRESET","params":{},"bindings":[{"from":"key","to":"target"}]}}
- Allowed presets: function_plot, desmos_graph, geometry_board, coordinate_plane, number_line, unit_circle, triangle_lab, area_shade, parametric_plot, inequality_region, transformation_lab, counting_grid, spinning_box, orbit_mesh, scene3d, particles2d, fusion_dt, projectile, gravity_orbit, pendulum, spring_mass, collision_1d, wave_1d
- Contest math: use geometry_board / desmos_graph / function_plot / coordinate_plane / triangle_lab / area_shade. Put figure elements in behavior.params.elements (points, segments, circles, polygons, functions, incircle). Put graph expressions in behavior.params.expressions as strings.
- Geometry MUST match the learner's CURRENT problem only. Never reuse a figure from an earlier chat turn or a different contest problem. Invent a clean coordinate system for THIS problem, then emit points/segments/circles that actually appear in it.
- Geometry points MUST include numeric "x" and "y" (never omit coords). Example: {"type":"point","name":"A","x":0,"y":12,"label":"A","fixed":true}. Diagram points should be fixed:true (not draggable). Segments use "from"/"to" point names. Intersection: {"type":"intersection","name":"G","from":"AF","to":"DE","label":"G"}. Incircle: {"type":"incircle","name":"ω","points":["E","G","F"],"label":"I"}.
- Set params.boundingbox to fit THIS figure (e.g. [-1,13,13,-1] for a side-12 square). Include midpoints, creases, folds, or other construction lines when the problem involves them — computed for this problem, not copied from templates.
- 3D toys: spinning_box or orbit_mesh with size/color/rotationSpeed in state + slider inputs.
- Physics: fusion_dt, projectile, gravity_orbit, pendulum, spring_mass, collision_1d, wave_1d, particles2d.
- Never emit executable JavaScript. Only declarative JSON.`;

/**
 * A weak fallback model pastes its scratchpad into the answer. `openrouter/free`
 * routes to whatever free model is available, and several of them write the
 * plan out loud: "The user wants to learn calculus. I need to recommend...",
 * "We need answer user." The learner must never see that, so thinking blocks go
 * first and then whole paragraphs that open with a note-to-self. A reply that is
 * nothing but notes comes back empty, and the caller says something honest
 * instead of showing the transcript.
 */
const THINK_BLOCK_RE = /<(?:thinking|thought|reasoning|scratchpad|analysis)>[\s\S]*?<\/(?:thinking|thought|reasoning|scratchpad|analysis)>/gi;
const THINK_LABEL_RE = /^\s*(?:thinking|analysis|scratchpad|reasoning)\s*:[^\n]*(?:\n(?!\s*\n)[^\n]*)*/i;
const SELF_TALK_RE =
    /^\s*(?:#{2,}\s*)?(?:we\s+(?:need|must|should)\s+(?:to\s+)?(?:answer\s+(?:the\s+)?(?:latest\s+)?(?:user|learner)|follow|craft|recommend|produce|reply|respond)|need\s+(?:answer|to\s+answer|to\s+follow)|the\s+user\s+(?:wants|said|asked|is\s+asking|has\s+been\s+asking)|user\s+(?:wants|asks|said)|i\s+(?:need|should|must|will)\s+(?:to\s+)?(?:answer|recommend|craft|reply|respond)|let'?s?\s+(?:craft|plan|analyze|figure|recommend)|follow(?:ing)?\s+(?:the\s+)?instructions|from\s+earlier\s+instructions|the\s+instructions\s+say|craft\s+(?:a\s+|the\s+)?(?:final\s+)?(?:response|answer)|(?:from|in)\s+available_courses|available_courses\s+(?:contains|has|holds|lists))/i;

/**
 * The same leak in its other shapes: a model narrating its own reading of the
 * chat before it answers ("Let me parse this conversation carefully", "Wait,
 * that's actually the assistant's message"), or arguing with the rules out loud
 * ("SIZE consideration", "But also need to end with"). Any paragraph that opens
 * like this is the model talking to itself, not to the learner.
 */
const NOTE_TO_SELF_RE =
    /^\s*(?:wait,?\s+that'?s|let\s+me\s+(?:re-?read|parse|check|think|analyze|look|see)|then\s+(?:the\s+)?(?:user|assistant|learner|tutor|coach)|size\s+consideration|but\s+also\s+need|also\s+need\s+to|so\s+i\s+can\s+omit|the\s+rule\s*:|consideration\s*:|the\s+conversation\s+ends\s+with)/i;

/** The turn note added right above the request, echoed back as if it were content. */
const INJECTED_INSTRUCTION_RE =
    /(?:^|\n)[ \t]*(?:instructions?:[ \t]*)?the\s+next\s+message\s+is\s+the\s+learner['\u2019]?s\s+latest\s+request[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*/gi;

/**
 * A model that continues a transcript instead of answering it labels its own
 * turns. Those labels are never part of a reply, so a label line ends the
 * usable text; a reply that OPENS with one is a replay and is thrown away.
 */
const SPEAKER_LABEL_RE = /^(?:you|coach|user|assistant|learner|tutor|system|human|ai)\s*[:\-–]/i;
const THEN_TURN_RE = /^then\s+(?:the\s+)?(?:user|assistant|learner|tutor|coach)\b/i;
/** A transcript puts the speaker alone on its line ("You", "Coach") before the text. */
const SPEAKER_WORD_RE = /^(?:you|coach|user|assistant|learner|tutor|system)$/i;
const COACH_LABEL_RE = /(?:^|\n)\s*coach\b/gi;

function cutTranscriptEcho(text) {
    const lines = String(text).split('\n');
    // A speaker word on its own line is never part of a reply to a learner: the
    // model is re-writing the transcript, so all of it goes.
    if (lines.some((line) => SPEAKER_WORD_RE.test(line.trim()))) return '';
    const at = lines.findIndex((line) => {
        const t = line.trim();
        return t && (SPEAKER_LABEL_RE.test(t) || THEN_TURN_RE.test(t));
    });
    if (at === 0) return '';
    if (at > 0) return lines.slice(0, at).join('\n');
    // No label at a line start, but the persona is speaking in turns anyway.
    if ((String(text).match(COACH_LABEL_RE) || []).length >= 2) return '';
    return text;
}

/**
 * OpenRouter honours `stop`, so a model that starts another speaker's turn is
 * cut off mid-token instead of halfway through the transcript it is replaying.
 * The provider caps this at four.
 */
const TUTOR_STOP_SEQUENCES = ['\nUser:', '\nCoach:', '\nAssistant:', '\nYou:'];

function stripReasoningLeak(text) {
    if (!text || typeof text !== 'string') return text;
    const withoutBlocks = String(text)
        .replace(THINK_BLOCK_RE, '\n\n')
        .replace(THINK_LABEL_RE, ' ')
        .replace(INJECTED_INSTRUCTION_RE, '\n\n');
    const usable = cutTranscriptEcho(withoutBlocks);
    if (!usable) return '';
    const kept = usable.split(/\n\s*\n/).filter((block) => {
        const firstLine = block.trim().split('\n')[0] || '';
        return !SELF_TALK_RE.test(firstLine) && !NOTE_TO_SELF_RE.test(firstLine);
    });
    return kept.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

function guardSocraticReply(text) {
    if (!text || typeof text !== 'string') return text;
    const t = text.trim();
    if (/^\d+(\.\d+)?$/.test(t)) {
        return "I can't give a final answer like that. What is the first relationship or formula that applies? Try writing what you know and what you need to find.";
    }
    return text;
}

function tryParseJson(jsonPart) {
    if (!jsonPart) return null;
    let s = String(jsonPart)
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
    try {
        return JSON.parse(s);
    } catch (_) {
        const arrMatch = s.match(/\[[\s\S]*\]/);
        if (arrMatch) {
            try {
                return JSON.parse(arrMatch[0]);
            } catch (__) {
                /* ignore */
            }
        }
        const objMatch = s.match(/\{[\s\S]*\}/);
        if (objMatch) {
            try {
                return JSON.parse(objMatch[0]);
            } catch (__) {
                /* ignore */
            }
        }
    }
    return null;
}

function splitReplyAndPayloads(raw) {
    if (!raw || typeof raw !== 'string') {
        return { replyText: '', rawRecs: [], rawWidgets: [] };
    }

    const markers = [];
    const recRe = /VEELEARN_RECOMMEND_JSON:\s*/gi;
    const widRe = /VEELEARN_WIDGET_JSON:\s*/gi;
    let m;
    while ((m = recRe.exec(raw)) !== null) {
        markers.push({ type: 'rec', index: m.index, len: m[0].length });
    }
    while ((m = widRe.exec(raw)) !== null) {
        markers.push({ type: 'widget', index: m.index, len: m[0].length });
    }
    markers.sort((a, b) => a.index - b.index);

    if (!markers.length) {
        let replyText = raw;
        let rawRecs = [];
        let rawWidgets = [];
        const bareRec = raw.match(/(\[[\s\S]*"courseId"[\s\S]*\])/);
        if (bareRec) {
            const parsed = tryParseJson(bareRec[1]);
            if (Array.isArray(parsed)) {
                rawRecs = parsed;
                replyText = raw.replace(bareRec[0], '').trim();
            }
        }
        const bareWid = raw.match(/(\[[\s\S]*"behavior"[\s\S]*"preset"[\s\S]*\])/);
        if (bareWid) {
            const parsed = tryParseJson(bareWid[1]);
            if (Array.isArray(parsed)) {
                rawWidgets = parsed;
                replyText = replyText.replace(bareWid[0], '').trim();
            }
        }
        return { replyText: replyText.trim(), rawRecs, rawWidgets };
    }

    const replyText = raw.slice(0, markers[0].index).trim();
    let rawRecs = [];
    let rawWidgets = [];

    for (let i = 0; i < markers.length; i++) {
        const start = markers[i].index + markers[i].len;
        const end = i + 1 < markers.length ? markers[i + 1].index : raw.length;
        const parsed = tryParseJson(raw.slice(start, end));
        if (markers[i].type === 'rec' && Array.isArray(parsed)) {
            rawRecs = parsed;
        } else if (markers[i].type === 'widget') {
            if (Array.isArray(parsed)) rawWidgets = parsed;
            else if (parsed && typeof parsed === 'object') rawWidgets = [parsed];
        }
    }

    return { replyText: replyText.trim(), rawRecs, rawWidgets };
}

/** Back-compat alias used by older call sites / tests */
function splitReplyAndRecommendations(raw) {
    const { replyText, rawRecs } = splitReplyAndPayloads(raw);
    return { replyText, rawRecs };
}

function validateRecommendations(rawRecs, allowedCatalog) {
    const byId = new Map(allowedCatalog.map((c) => [Number(c.id), c]));
    const out = [];
    const seen = new Set();
    for (const r of rawRecs) {
        const id = parseInt(r?.courseId ?? r?.id, 10);
        if (Number.isNaN(id) || seen.has(id)) continue;
        const row = byId.get(id);
        if (!row) continue;
        seen.add(id);
        out.push({
            courseId: id,
            title: row.title,
            courseType: row.course_type || 'single',
            gradeLevel: row.grade_level != null ? Number(row.grade_level) : null,
            likeCount: Number(row.like_count) || 0,
            units: Number(row.units) || 0,
            questions: Number(row.questions) || 0,
            reason: typeof r.reason === 'string' ? r.reason.slice(0, 240) : 'A good match from Veelearn for what you asked.'
        });
        if (out.length >= 3) break;
    }
    return out;
}

function clampNum(n, lo, hi, fallback) {
    const v = Number(n);
    if (!Number.isFinite(v)) return fallback;
    return Math.min(hi, Math.max(lo, v));
}

function sanitizeExpr(expr) {
    if (typeof expr !== 'string') return null;
    const s = expr.trim().slice(0, 200);
    if (!s) return null;
    // Allow common math tokens; reject obvious script payloads
    if (/[;{}`\\]|<|>|script|function|=>|eval|window|document/i.test(s)) return null;
    if (!/^[\d\sA-Za-z_+\-*/^().,=<>!|&πθαβγ√]+$/.test(s)) return null;
    return s;
}

function sanitizeElements(elements) {
    if (!Array.isArray(elements)) return [];
    const allowedTypes = new Set([
        'point',
        'line',
        'segment',
        'circle',
        'polygon',
        'intersection',
        'tangent',
        'function',
        'text',
        'angle',
        'arc',
        'vector',
        'glider',
        'perpendicular',
        'parallel',
        'midpoint',
        'ray',
        'incircle',
        'incenter'
    ]);
    return elements.slice(0, 40).map((el, i) => {
        if (!el || typeof el !== 'object') return null;
        const type = String(el.type || '').toLowerCase();
        if (!allowedTypes.has(type)) return null;
        const out = { type };
        if (el.name != null) out.name = String(el.name).slice(0, 24);
        if (el.label != null) out.label = String(el.label).slice(0, 48);
        if (el.color != null) out.color = String(el.color).slice(0, 24);
        if (el.from != null) out.from = String(el.from).slice(0, 24);
        if (el.to != null) out.to = String(el.to).slice(0, 24);
        if (el.center != null) out.center = String(el.center).slice(0, 24);
        if (el.through != null) out.through = String(el.through).slice(0, 24);
        if (el.radius != null) out.radius = clampNum(el.radius, 0, 1000, 1);
        // Accept x/y or coords/pos/[x,y]
        let x = el.x;
        let y = el.y;
        if ((x == null || y == null) && Array.isArray(el.coords) && el.coords.length >= 2) {
            x = el.coords[0];
            y = el.coords[1];
        }
        if ((x == null || y == null) && Array.isArray(el.pos) && el.pos.length >= 2) {
            x = el.pos[0];
            y = el.pos[1];
        }
        if ((x == null || y == null) && Array.isArray(el.position) && el.position.length >= 2) {
            x = el.position[0];
            y = el.position[1];
        }
        if (x != null) out.x = clampNum(x, -1000, 1000, 0);
        if (y != null) out.y = clampNum(y, -1000, 1000, 0);
        out.fixed = el.fixed === false ? false : true;
        if (el.x2 != null) out.x2 = clampNum(el.x2, -1000, 1000, 0);
        if (el.y2 != null) out.y2 = clampNum(el.y2, -1000, 1000, 0);
        if (Array.isArray(el.points)) {
            out.points = el.points.slice(0, 16).map((p) => String(p).slice(0, 24));
        }
        if (el.expr != null) {
            const e = sanitizeExpr(el.expr);
            if (e) out.expr = e;
        }
        if (el.text != null) out.text = String(el.text).slice(0, 120);
        if (!out.name) out.name = `${type}_${i}`;
        return out;
    }).filter(Boolean);
}

function sanitizeParams(params) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
    const out = {};
    for (const [k, v] of Object.entries(params)) {
        const key = String(k).slice(0, 48);
        if (key === 'elements') {
            out.elements = sanitizeElements(v);
            continue;
        }
        if (key === 'expressions' && Array.isArray(v)) {
            out.expressions = v.map(sanitizeExpr).filter(Boolean).slice(0, 12);
            continue;
        }
        if (key === 'objects' && Array.isArray(v)) {
            out.objects = v.slice(0, 24).map((o) => {
                if (!o || typeof o !== 'object') return null;
                return {
                    type: String(o.type || 'box').slice(0, 24),
                    color: o.color != null ? String(o.color).slice(0, 24) : undefined,
                    x: clampNum(o.x, -100, 100, 0),
                    y: clampNum(o.y, -100, 100, 0),
                    z: clampNum(o.z, -100, 100, 0),
                    size: clampNum(o.size, 0.01, 50, 1),
                    expr: sanitizeExpr(o.expr) || undefined
                };
            }).filter(Boolean);
            continue;
        }
        if (key === 'boundingbox' && Array.isArray(v) && v.length === 4) {
            out.boundingbox = v.map((n) => clampNum(n, -1000, 1000, 0));
            continue;
        }
        if (typeof v === 'number' && Number.isFinite(v)) {
            out[key] = clampNum(v, -1e6, 1e6, 0);
        } else if (typeof v === 'boolean') {
            out[key] = v;
        } else if (typeof v === 'string') {
            const e = sanitizeExpr(v);
            out[key] = e != null ? e : String(v).slice(0, 120);
        } else if (Array.isArray(v) && v.every((x) => typeof x === 'number')) {
            out[key] = v.slice(0, 8).map((n) => clampNum(n, -1e6, 1e6, 0));
        }
    }
    return out;
}

function sanitizeState(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return {};
    const out = {};
    for (const [k, v] of Object.entries(state)) {
        const key = String(k).slice(0, 48);
        if (typeof v === 'number' && Number.isFinite(v)) out[key] = clampNum(v, -1e9, 1e9, 0);
        else if (typeof v === 'boolean') out[key] = v;
        else if (typeof v === 'string') out[key] = String(v).slice(0, 64);
        else if (Array.isArray(v) && v.every((x) => typeof x === 'number') && v.length <= 64) {
            out[key] = v.map((n) => clampNum(n, -1e9, 1e9, 0));
        }
    }
    return out;
}

function sanitizeInputs(inputs) {
    if (!Array.isArray(inputs)) return [];
    return inputs.slice(0, 12).map((inp) => {
        if (!inp || typeof inp !== 'object') return null;
        const type = String(inp.type || 'slider').toLowerCase();
        if (!INPUT_TYPES.has(type)) return null;
        const key = String(inp.key || '').slice(0, 48);
        if (!key) return null;
        const out = {
            key,
            type,
            label: String(inp.label || key).slice(0, 64)
        };
        if (type === 'slider' || type === 'number') {
            out.min = clampNum(inp.min, -1e6, 1e6, 0);
            out.max = clampNum(inp.max, -1e6, 1e6, 100);
            out.step = clampNum(inp.step, 0.0001, 1e6, 1);
            if (out.min > out.max) {
                const t = out.min;
                out.min = out.max;
                out.max = t;
            }
        }
        if (type === 'select' && Array.isArray(inp.options)) {
            out.options = inp.options.map((o) => String(o).slice(0, 32)).slice(0, 16);
        }
        if (type === 'button' && inp.action != null) {
            out.action = String(inp.action).slice(0, 32);
        }
        return out;
    }).filter(Boolean);
}

function sanitizeOutputs(outputs) {
    if (!Array.isArray(outputs)) return [];
    return outputs.slice(0, 8).map((o) => {
        if (!o || typeof o !== 'object') return null;
        const type = String(o.type || 'stat').toLowerCase();
        if (!OUTPUT_TYPES.has(type)) return null;
        const key = String(o.key || '').slice(0, 48);
        if (!key) return null;
        return {
            key,
            type,
            label: String(o.label || key).slice(0, 64)
        };
    }).filter(Boolean);
}

function validateWidgetSpecs(rawWidgets) {
    if (!Array.isArray(rawWidgets)) return [];
    const out = [];
    for (const w of rawWidgets.slice(0, 3)) {
        if (!w || typeof w !== 'object') continue;
        const preset = normalizePreset(w.behavior?.preset || w.preset || '');
        if (!preset) continue;

        let viewType = String(w.view?.type || '').toLowerCase();
        if (!VIEW_TYPES.has(viewType)) {
            // Infer view from preset
            if (preset === 'desmos_graph') viewType = 'desmos';
            else if (
                [
                    'function_plot',
                    'geometry_board',
                    'coordinate_plane',
                    'number_line',
                    'unit_circle',
                    'triangle_lab',
                    'area_shade',
                    'parametric_plot',
                    'inequality_region',
                    'transformation_lab',
                    'counting_grid'
                ].includes(preset)
            ) {
                viewType = preset === 'desmos_graph' ? 'desmos' : preset.includes('geometry') || preset === 'triangle_lab' ? 'geometry' : 'function';
            } else if (preset === 'spinning_box' || preset === 'orbit_mesh' || preset === 'scene3d') {
                viewType = preset === 'scene3d' ? 'scene3d' : 'sim3d';
            } else if (preset === 'particles2d' || preset === 'fusion_dt') {
                viewType = 'particles2d';
            } else {
                viewType = 'canvas2d';
            }
        }

        const view = {
            type: viewType,
            width: clampNum(w.view?.width, 240, 900, 520),
            height: clampNum(w.view?.height, 180, 700, 320)
        };

        const behavior = {
            preset,
            params: sanitizeParams(w.behavior?.params || w.params || {}),
            bindings: Array.isArray(w.behavior?.bindings)
                ? w.behavior.bindings.slice(0, 20).map((b) => ({
                      from: String(b.from || '').slice(0, 48),
                      to: String(b.to || '').slice(0, 48)
                  })).filter((b) => b.from && b.to)
                : []
        };

        out.push({
            id: String(w.id || `w${out.length + 1}`).slice(0, 48),
            title: String(w.title || behavior.preset).slice(0, 80),
            objective: w.objective != null ? String(w.objective).slice(0, 200) : '',
            view,
            state: sanitizeState(w.state),
            inputs: sanitizeInputs(w.inputs),
            outputs: sanitizeOutputs(w.outputs),
            behavior
        });
    }
    return out;
}

// Grade parsing lives in grade-gate.js so the planner and the tutor agree.
const extractGradeHints = gradeGate.extractGradeHints;

const ADVANCED_TOPIC_RE =
    /\b(algebra(?:\s*[12])?|pre-?algebra|pre-?calc(?:ulus)?|calculus|trigonometry|trig|linear algebra|differential|mathcounts|math\s*counts|amc\s*8|amc\s*10|amc\s*12|aime|olympiad|competition math|ap calculus|sat math|honors algebra)\b/i;

function gradeMentionRe(g) {
    const ordinals = {
        1: '1st|first',
        2: '2nd|second',
        3: '3rd|third',
        4: '4th|fourth',
        5: '5th|fifth',
        6: '6th|sixth',
        7: '7th|seventh',
        8: '8th|eighth',
        9: '9th|ninth',
        10: '10th|tenth',
        11: '11th|eleventh',
        12: '12th|twelfth'
    };
    const ord = ordinals[g] || `${g}th`;
    return new RegExp(`\\b(?:grade\\s*${g}|${ord}\\s*grade)\\b`, 'i');
}

function courseHaystack(course) {
    return `${course.title || ''} ${course.desc_preview || course.description || ''}`.toLowerCase();
}

function courseFitsPrompt(message, course) {
    const msg = String(message || '').toLowerCase();
    const grades = extractGradeHints(msg);
    const tokens = tokenizeForMatch(msg);
    const hay = courseHaystack(course);
    const title = String(course.title || '').toLowerCase();
    const g = course.grade_level != null ? Number(course.grade_level) : null;

    if (grades.length) {
        const mentionsGrade =
            (g != null && grades.includes(g)) ||
            grades.some((wanted) => gradeMentionRe(wanted).test(hay));
        if (!mentionsGrade) return false;
        if (grades.every((x) => x <= 5) && ADVANCED_TOPIC_RE.test(hay)) return false;
    } else if (ADVANCED_TOPIC_RE.test(msg) === false && ADVANCED_TOPIC_RE.test(hay) && /\b(grade|elementary|basic|beginner|1st|first)\b/.test(msg)) {
        return false;
    }

    if (/\bmath/.test(msg) && !/\b(math|algebra|geometry|arithmetic|counting|number|fraction|calculus)\b/.test(hay)) {
        return false;
    }
    if (/\bphysics\b/.test(msg) && !/\b(physics|mechanics|force|motion|energy|electric|magnet|wave)\b/.test(hay)) {
        return false;
    }
    if (/\bchem/.test(msg) && !/\bchem/.test(hay)) {
        return false;
    }

    let tokenHits = 0;
    for (const t of tokens) {
        if (title.includes(t) || hay.includes(t)) tokenHits += 1;
    }
    if (grades.length && (g != null && grades.includes(g))) return true;
    return tokenHits > 0;
}

function tokenizeForMatch(text) {
    return (
        String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s+#]/g, ' ')
            .split(/\s+/)
            .filter((w) => w.length > 2 && !['the', 'and', 'for', 'want', 'learn', 'course', 'with', 'that', 'this', 'have', 'dont', "don't", 'know', 'please', 'recommend', 'something', 'about'].includes(w))
            // "physical science" names the physics maps; the catalog titles say
            // "Physics", so match the adjective to its subject.
            .flatMap((w) => (w === 'physical' ? [w, 'physics'] : [w]))
    );
}

/**
 * Phase 3: the dashboard coach offers a session when the learner states an
 * intent it can serve. Pure rules — no model call, no extra latency, and the
 * session route validates the track anyway.
 */
function buildSessionOffer({ message, grade } = {}) {
    const text = String(message || '');
    if (!/session|practi[cs]e|revise|revision|prepare|prep|exam|test|quiz me|drill|study plan|get better at|improve/i.test(text)) {
        return null;
    }
    const g = Number(grade);
    const track = Number.isFinite(g) ? (g <= 8 ? 'math.g8' : g <= 10 ? 'algebra1' : 'sat.math') : 'math.g8';
    const minutes = /40|forty|hour/i.test(text) ? 40 : /10|ten minute|quick|short/i.test(text) ? 10 : 20;
    const name = track === 'math.g8' ? 'grade 8 math' : track === 'algebra1' ? 'algebra 1' : 'SAT math';
    return {
        minutes,
        track,
        label: `A ${minutes}-minute session on ${name} would move this fastest.`,
        href: `session.html?minutes=${minutes}&track=${encodeURIComponent(track)}`
    };
}

function wantsCourseRecommendation(message) {
    const msg = String(message || '').toLowerCase();
    return (
        /\b(recommend|suggestion|suggest|enroll|course|learn|stud(y|ying)|teach me|where (do|should) i start|help me (with|learn)|grade|math|science|physics|chem|algebra|geometry|bio)\b/.test(
            msg
        ) || extractGradeHints(msg).length > 0
    );
}

function wantsVisualization(message, historyBlob) {
    const msg = String(message || '').toLowerCase();
    const hist = String(historyBlob || '').toLowerCase();
    const blob = `${msg}\n${hist}`;

    const vizIntent =
        /\b(visuali[sz]e|graph|plot|draw|diagram|figure|sketch|simulat|interactive|animat|spinning|cube|sphere|wave|fusion|pendulum|projectile)\b/.test(
            msg
        ) ||
        /\b(show|see|make|create|build|give)\b.{0,24}\b(it|this|that|me|diagram|figure|graph|picture|drawing|sim)\b/.test(
            msg
        ) ||
        /\b(can you|could you|please)\b.{0,20}\b(draw|show|graph|plot|visual)/.test(msg) ||
        /y\s*=\s*[^\n]{1,80}/i.test(message) ||
        /\$\$[\s\S]+\$\$/.test(message);

    const mathFigureContext =
        /\b(amc|mathcounts|geometry|rectangle|triangle|circle|quadrilateral|polygon|inscribed|tangent|intersect|segment|parabola|quadratic|polynomial|coordinate|unit circle|number line|wave|fusion|plasma|projectile|orbit|pendulum|spring|square|fold|crease|midpoint)\b/.test(
            blob
        );

    // Vague follow-ups like "visualize it?" still force when recent chat is geometry/physics
    if (vizIntent) return true;
    // Long contest / construction problems usually need a figure even without "draw"
    if (
        msg.length > 80 &&
        /\b(amc|mathcounts|rectangle|triangle|circle|inscribed|square|fold|crease|midpoint|intersect|quadrilateral|polygon)\b/.test(
            msg
        ) &&
        /\b(find|what is|length|radius|area|crease|fold)\b/.test(msg)
    ) {
        return true;
    }
    if (mathFigureContext && /\b(help|how|what|find|radius|length|area|crease)\b/.test(msg) && msg.length > 40) {
        return /\b(amc|mathcounts|rectangle|triangle|circle|inscribed|square|fold|crease)\b/.test(msg);
    }
    return false;
}

/** Detect leftover canned AF/DE rectangle figure so we can discard it for unrelated problems. */
function isLegacyAmcRectWidget(widget) {
    if (!widget?.behavior || !['geometry_board', 'coordinate_plane'].includes(widget.behavior.preset)) {
        return false;
    }
    const pts = (widget.behavior.params?.elements || []).filter((e) => e && e.type === 'point');
    const by = {};
    pts.forEach((p) => {
        if (p.name) by[String(p.name).toUpperCase()] = p;
    });
    const near = (p, x, y) => p && Math.abs(Number(p.x) - x) < 0.05 && Math.abs(Number(p.y) - y) < 0.05;
    // Old hardcoded template always placed E≈(3,4) and F≈(2,0)
    return near(by.E, 3, 4) && near(by.F, 2, 0);
}

function messageIsLegacyAmcRectProblem(message) {
    const m = String(message || '');
    return /\bAE\s*=\s*3\b/i.test(m) && /\bDF\s*=\s*2\b/i.test(m);
}

/**
 * Build a geometry_board ONLY from coordinates explicitly stated in text
 * (e.g. A = (0, 12)). Never invent a canned contest figure.
 */
function buildGeometryFromExplicitCoords(text) {
    const src = String(text || '');
    const coordRe = /\b([A-Z])\s*=\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/gi;
    const coords = {};
    let m;
    while ((m = coordRe.exec(src)) !== null) {
        coords[m[1].toUpperCase()] = { x: Number(m[2]), y: Number(m[3]) };
    }
    const names = Object.keys(coords);
    if (names.length < 2) return [];

    const elements = names.map((n) => ({
        type: 'point',
        name: n,
        x: coords[n].x,
        y: coords[n].y,
        label: n,
        fixed: true
    }));

    const seenSeg = new Set();
    const addSeg = (a, b, color) => {
        if (!coords[a] || !coords[b]) return;
        const key = [a, b].sort().join('');
        if (seenSeg.has(key)) return;
        seenSeg.add(key);
        elements.push({ type: 'segment', name: `${a}${b}`, from: a, to: b, color: color || 'blue' });
    };

    // If ABCD (or similar) all exist, outline the quadrilateral in order
    const quad = ['A', 'B', 'C', 'D'].filter((n) => coords[n]);
    if (quad.length === 4) {
        for (let i = 0; i < 4; i += 1) addSeg(quad[i], quad[(i + 1) % 4], 'blue');
    }

    // Segments / creases named in prose: "segment PQ", "crease MN", "side AB"
    const segRe = /\b(?:segments?|creases?|folds?|sides?|lines?)\s+([A-Z])([A-Z])\b/gi;
    while ((m = segRe.exec(src)) !== null) {
        addSeg(m[1].toUpperCase(), m[2].toUpperCase(), /crease|fold/i.test(m[0]) ? 'red' : 'blue');
    }

    const xs = names.map((n) => coords[n].x);
    const ys = names.map((n) => coords[n].y);
    const pad = 1.2;
    const minX = Math.min(...xs) - pad;
    const maxX = Math.max(...xs) + pad;
    const minY = Math.min(...ys) - pad;
    const maxY = Math.max(...ys) + pad;

    return validateWidgetSpecs([
        {
            id: 'auto-geo-coords',
            title: 'Geometry Diagram',
            objective: 'Figure from stated coordinates',
            view: { type: 'geometry', width: 520, height: 360 },
            state: {},
            inputs: [],
            outputs: [],
            behavior: {
                preset: 'geometry_board',
                params: {
                    boundingbox: [minX, maxY, maxX, minY],
                    elements
                }
            }
        }
    ]);
}

/** Last-resort empty plane sized from a mentioned side length, if any. */
function blankCoordinatePlane(text) {
    const src = String(text || '');
    const side =
        src.match(/\bside(?:\s+length)?(?:\s+of)?\s*(?:\$)?(\d+(?:\.\d+)?)/i) ||
        src.match(/\b(?:length|width|height)\s*(?:=|of|:)?\s*\$?(\d+(?:\.\d+)?)/i);
    const n = side ? Math.max(2, Number(side[1])) : 6;
    const pad = Math.max(1, n * 0.15);
    return validateWidgetSpecs([
        {
            id: 'auto-plane',
            title: 'Coordinate Plane',
            objective: 'Blank plane — describe what to add next',
            view: { type: 'geometry', width: 520, height: 360 },
            state: {},
            inputs: [],
            outputs: [],
            behavior: {
                preset: 'coordinate_plane',
                params: { boundingbox: [-pad, n + pad, n + pad, -pad], elements: [] }
            }
        }
    ]);
}

function autoFunctionWidget(message) {
    const m =
        String(message).match(/y\s*=\s*([^\n]+)/i) ||
        String(message).match(/\bgraph\s+(?:of\s+)?([^\n]+)/i) ||
        String(message).match(/\bplot\s+(?:of\s+)?([^\n]+)/i);
    if (!m) return [];
    const expr = sanitizeExpr(m[1].replace(/[.?!]+$/, '').trim());
    if (!expr) return [];
    return validateWidgetSpecs([
        {
            id: 'auto-fn',
            title: 'Graph',
            objective: 'Auto graph from your expression',
            view: { type: 'desmos', width: 520, height: 320 },
            state: {},
            inputs: [],
            outputs: [],
            behavior: {
                preset: 'desmos_graph',
                params: { expressions: [expr.startsWith('y') ? expr : `y=${expr}`] }
            }
        }
    ]);
}

/** True when geometry widget has no usable plotted points (often all stuck at origin). */
function isBrokenGeometryWidget(widget) {
    if (!widget?.behavior) return true;
    const preset = widget.behavior.preset;
    if (!['geometry_board', 'coordinate_plane'].includes(preset)) return false;
    const els = widget.behavior.params?.elements || [];
    const pts = els.filter((e) => e && e.type === 'point');
    if (pts.length < 2) return true;
    const withCoords = pts.filter(
        (p) => p.x != null && p.y != null && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))
    );
    if (withCoords.length < 2) return true;
    const allSame = withCoords.every(
        (p) => Number(p.x) === Number(withCoords[0].x) && Number(p.y) === Number(withCoords[0].y)
    );
    return allSame;
}

function isGeometryIntent(text) {
    const t = String(text || '').toLowerCase();
    return (
        /\b(amc|mathcounts|geometry|rectangle|triangle|circle|inscribed|segment|intersect|quadrilateral|coordinate|inradius|circum|square|fold|crease|midpoint|paper|polygon|perpendicular|bisector)\b/.test(
            t
        ) || /\b[A-Z]\s*=\s*\(/.test(text || '')
    );
}

function hasGoodGeometryWidget(widgets) {
    return (widgets || []).some(
        (w) =>
            ['geometry_board', 'coordinate_plane'].includes(w.behavior?.preset) && !isBrokenGeometryWidget(w)
    );
}

/** Deterministic widgets when the model forgets JSON. historyBlob = recent chat text. */
function autoFallbackWidgets(message, historyBlob) {
    const msg = String(message || '');
    const msgLower = msg.toLowerCase();
    const combined = `${message}\n${historyBlob || ''}`;

    // Current-message intent wins over stale history
    const msgGeo = isGeometryIntent(msg);
    const msgCube = /\b(spinning\s*)?(cube|box)\b|\b3d\s*cube\b/.test(msgLower);
    const msgFusion = /\bfusion\b|\bplasma\b|\bdeuterium\b|\btritium\b/.test(msgLower);
    const msgWave = /\bwave\b|\bsine\b|\bstanding wave\b|\btraveling wave\b/.test(msgLower);
    const msgQuad = /\bquadratic\b|\bparabola\b|\ba\s*\*\s*x\s*\^\s*2\b|\by\s*=\s*a/.test(msgLower);
    const vizAsk = /\b(visuali[sz]e|draw|diagram|figure|sketch|plot|graph)\b/.test(msgLower);

    // Geometry: only reconstruct from explicit coords in THIS message/reply — never a canned figure
    if (msgGeo || (vizAsk && isGeometryIntent(msg) && !msgFusion && !msgCube && !msgWave)) {
        const fromCoords = buildGeometryFromExplicitCoords(combined);
        if (fromCoords.length) return fromCoords;
        return blankCoordinatePlane(msg);
    }

    if (msgCube) {
        return validateWidgetSpecs([
            {
                id: 'auto-cube',
                title: '3D Cube Simulator',
                objective: 'Interactive spinning cube — adjust size, color, and speed',
                view: { type: 'sim3d', width: 520, height: 320 },
                state: { size: 200, color: 'red', rotationSpeed: 1, rotating: true },
                inputs: [
                    { key: 'rotationSpeed', type: 'slider', label: 'Rotation Speed', min: 0, max: 5, step: 0.1 },
                    { key: 'size', type: 'slider', label: 'Cube Size', min: 50, max: 300, step: 5 },
                    {
                        key: 'color',
                        type: 'select',
                        label: 'Cube Color',
                        options: ['red', 'blue', 'green', 'orange', 'purple']
                    }
                ],
                outputs: [],
                behavior: { preset: 'spinning_box', params: {} }
            }
        ]);
    }

    if (msgFusion) {
        return validateWidgetSpecs([
            {
                id: 'auto-fusion',
                title: 'D-T Fusion Simulator',
                objective: 'Interactive particle fusion chamber — temperature, density, and field change the plasma',
                view: { type: 'particles2d', width: 520, height: 320 },
                state: { temperature: 10, density: 50, magneticField: 50, energyMeV: 0, paused: false },
                inputs: [
                    { key: 'temperature', type: 'slider', label: 'Temperature (keV)', min: 1, max: 40, step: 1 },
                    { key: 'density', type: 'slider', label: 'Plasma Density', min: 10, max: 100 },
                    { key: 'magneticField', type: 'slider', label: 'Magnetic Field', min: 10, max: 100 },
                    { key: 'paused', type: 'toggle', label: 'Pause' },
                    { key: 'reset', type: 'button', label: 'Reset', action: 'reset' }
                ],
                outputs: [
                    { key: 'energyMeV', type: 'stat', label: 'Energy Output (MeV)' },
                    { key: 'fusionRateSeries', type: 'sparkline', label: 'Fusion Rate' }
                ],
                behavior: {
                    preset: 'fusion_dt',
                    params: {
                        velocityScale: 'sqrt_temperature',
                        fusionDistance: 10,
                        energyPerFusionMeV: 17.6
                    }
                }
            }
        ]);
    }

    if (msgWave) {
        return validateWidgetSpecs([
            {
                id: 'auto-wave',
                title: 'Wave Simulator',
                objective: 'Traveling wave — amplitude, frequency, and speed are live',
                view: { type: 'canvas2d', width: 520, height: 280 },
                state: { amplitude: 40, frequency: 1, speed: 1 },
                inputs: [
                    { key: 'amplitude', type: 'slider', label: 'Amplitude', min: 0, max: 80, step: 1 },
                    { key: 'frequency', type: 'slider', label: 'Frequency', min: 0.2, max: 4, step: 0.1 },
                    { key: 'speed', type: 'slider', label: 'Wave Speed', min: 0, max: 4, step: 0.1 }
                ],
                outputs: [],
                behavior: { preset: 'wave_1d', params: {} }
            }
        ]);
    }

    if (msgQuad) {
        return validateWidgetSpecs([
            {
                id: 'auto-quad',
                title: 'Quadratic Explorer',
                objective: 'Visualize y = a·x² with a live coefficient slider',
                view: { type: 'function', width: 520, height: 320 },
                state: { a: 1 },
                inputs: [{ key: 'a', type: 'slider', label: 'Coefficient (a)', min: -5, max: 5, step: 0.1 }],
                outputs: [],
                behavior: {
                    preset: 'function_plot',
                    params: { expressions: ['a * x^2'], boundingbox: [-6, 6, 6, -6] }
                }
            }
        ]);
    }

    // History-assisted geometry follow-up ("visualize it") — still no canned figure
    if (vizAsk && isGeometryIntent(combined)) {
        const fromCoords = buildGeometryFromExplicitCoords(combined);
        if (fromCoords.length) return fromCoords;
        return blankCoordinatePlane(msg || combined);
    }

    const fn = autoFunctionWidget(message);
    if (fn.length) return fn;

    if (vizAsk) {
        return blankCoordinatePlane(msg);
    }

    return [];
}

/**
 * Rank courses that actually fit the prompt, then pick the most liked.
 * Child units of masters are excluded from the catalog before this runs.
 */
/**
 * Words that ask a question but name no subject. They must not count as a topic
 * here, or "what?" would look like a request the catalog cannot serve.
 */
const NON_TOPIC_WORDS = new Set([
    'what', 'when', 'where', 'which', 'how', 'why', 'who', 'can', 'could', 'should', 'would', 'help',
    'need', 'use', 'good', 'best', 'start', 'today', 'now', 'again', 'more', 'some', 'any', 'does',
    'did', 'doing', 'like', 'make', 'give', 'show', 'tell', 'explain', 'understand', 'study', 'studying',
    'work', 'working', 'problem', 'problems', 'question', 'questions', 'learn', 'learning', 'math',
    'science', 'topic', 'topics', 'thing', 'things', 'stuff', 'right', 'also', 'just', 'really',
    'actually', 'from', 'into', 'then', 'than', 'them', 'they', 'this', 'very', 'with', 'have', 'has',
    'was', 'were', 'been', 'being', 'because', 'while', 'after', 'before', 'between', 'about', 'want'
]);

/**
 * The learner's latest message is the request, so the picks have to touch it.
 * A weak fallback model keeps answering an older turn: asked to learn
 * MATHCOUNTS it recommends the calculus maps from three messages ago. When the
 * message names a topic the catalog covers, only outlines touching that topic
 * survive; when it names a topic the catalog does not cover, a pick on another
 * subject is not an answer either and is dropped.
 */
function filterRecommendationsToLatest(recommendations, message, catalog) {
    if (!recommendations.length) return { recommendations, missingTopics: [] };
    const topics = tokenizeForMatch(message).filter((t) => !NON_TOPIC_WORDS.has(t));
    if (!topics.length) return { recommendations, missingTopics: [] };

    const covered = topics.filter((t) => catalog.some((c) => courseHaystack(c).includes(t)));
    if (!covered.length) {
        return { recommendations: [], missingTopics: topics.slice(0, 2) };
    }
    const kept = recommendations.filter((r) => {
        const row = catalog.find((c) => Number(c.id) === Number(r.courseId));
        const hay = row ? courseHaystack(row) : String(r.title || '').toLowerCase();
        return covered.some((t) => hay.includes(t));
    });
    return { recommendations: kept, missingTopics: [] };
}

function fallbackRecommendations(message, catalog, limit = 3, grade = null) {
    if (!catalog?.length) return [];
    const grades = extractGradeHints(message);

    const fits = catalog.filter((c) => courseFitsPrompt(message, c));
    fits.sort((a, b) => {
        // Closest grade band first, then the fuller outline: the catalog is
        // outlines only, so questions and units are its real size.
        const da = gradeGate.gradeDistance(a, grade);
        const db = gradeGate.gradeDistance(b, grade);
        if (da !== db) return da - db;
        const qa = Number(a.questions) || 0;
        const qb = Number(b.questions) || 0;
        if (qa !== qb) return qb - qa;
        const ua = Number(a.units) || 0;
        const ub = Number(b.units) || 0;
        if (ua !== ub) return ub - ua;
        return (Number(b.like_count) || 0) - (Number(a.like_count) || 0);
    });
    const pick = fits.slice(0, limit);

    return pick.map((row) => ({
        courseId: Number(row.id),
        title: row.title,
        courseType: row.course_type || 'single',
        gradeLevel: row.grade_level != null ? Number(row.grade_level) : null,
        likeCount: Number(row.like_count) || 0,
        units: Number(row.units) || 0,
        questions: Number(row.questions) || 0,
        reason: `${Number(row.questions) || 0} questions across ${Number(row.units) || 0} unit${
            Number(row.units) === 1 ? '' : 's'
        }${grades.length ? `, written for grades ${grades.join('–')}` : ''}.`
    }));
}

/**
 * The model names the outline in its prose but forgets the JSON block, so the
 * learner gets "open it below" with nothing below. The reply is the best
 * evidence of what it meant: any catalog outline it actually names becomes the
 * recommendation. Markdown emphasis and punctuation are stripped first, so
 * "**MathCounts Counting & Combinatorics**" matches the stored title.
 */
function recommendationFromText(text, catalog) {
    if (!text || !catalog?.length) return [];
    const normalize = (s) =>
        String(s || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
    const plain = normalize(text);
    if (!plain) return [];

    const hits = [];
    for (const row of catalog) {
        const title = normalize(row.title);
        if (title.length < 6) continue;
        const at = plain.indexOf(title);
        if (at !== -1) {
            hits.push({ row, at, exact: true });
            continue;
        }
        // "Mathcounts/AMC 8 Algebra" for "MathCounts AMC 8 Algebra": every
        // meaningful word of the title present is close enough.
        const words = title.split(' ').filter((w) => w.length > 2);
        if (words.length >= 2 && words.every((w) => plain.includes(w))) {
            hits.push({ row, at: plain.indexOf(words[0]), exact: false });
        }
    }
    if (!hits.length) return [];

    // Exact titles first, then by where they appear: the tutor's first mention
    // is the one it is actually pointing at.
    hits.sort((a, b) => Number(b.exact) - Number(a.exact) || a.at - b.at);
    const seen = new Set();
    const out = [];
    for (const { row } of hits) {
        const id = Number(row.id);
        if (seen.has(id)) continue;
        seen.add(id);
        const units = Number(row.units) || 0;
        const questions = Number(row.questions) || 0;
        out.push({
            courseId: id,
            title: row.title,
            courseType: row.course_type || 'single',
            gradeLevel: row.grade_level != null ? Number(row.grade_level) : null,
            likeCount: Number(row.like_count) || 0,
            units,
            questions,
            reason: `${questions} questions across ${units} unit${units === 1 ? '' : 's'}.`
        });
        if (out.length >= 3) break;
    }
    return out;
}

function parseWidgetsJsonColumn(raw) {
    if (raw == null || raw === '') return [];
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function createAiTutorHandlers({ query, aiChatCompletion, apiResponse }) {
    async function maybeRefreshLearningProfile(userId) {
        const rows = await query(
            'SELECT COUNT(*) AS cnt FROM ai_tutor_messages WHERE user_id = ? AND role = ?',
            [userId, 'user']
        );
        const cnt = rows[0]?.cnt || 0;
        if (cnt === 0 || cnt % 10 !== 0) return;

        const recent = await query(
            `SELECT role, content FROM ai_tutor_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT 24`,
            [userId]
        );
        const lines = recent
            .reverse()
            .map((r) => `${r.role}: ${String(r.content).slice(0, 500)}`)
            .join('\n');

        const summaryMessages = [
            {
                role: 'system',
                content:
                    'Summarize in 3-5 short bullet points how this student tends to learn: question style, common struggles, pace, and grade/level if known. No PII, no email. Plain text bullets only.'
            },
            { role: 'user', content: lines }
        ];

        try {
            const s = await aiChatCompletion(summaryMessages, { max_tokens: 300, temperature: 0.25 });
            await query(
                `INSERT INTO user_learning_profile (user_id, summary_text) VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE summary_text = VALUES(summary_text)`,
                [userId, s.slice(0, 4000)]
            );
        } catch (e) {
            console.warn('Learning profile refresh skipped:', e.message);
        }
    }

    return {
        async chat(req, res) {
            const userId = req.user.id;
            let message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
            if (!message) {
                return apiResponse(res, 400, 'Message is required');
            }
            if (message.length > 8000) {
                message = message.slice(0, 8000);
            }

            let courseId = null;
            if (req.body?.courseId != null && req.body.courseId !== '') {
                const cid = parseInt(req.body.courseId, 10);
                if (!Number.isNaN(cid)) courseId = cid;
            }

            let courseTitle = null;
            if (courseId != null) {
                const cr = await query('SELECT id, title FROM courses WHERE id = ? LIMIT 1', [courseId]);
                if (cr.length) courseTitle = cr[0].title;
            }

            const enrolled = await query(
                `SELECT c.id, c.title FROM enrollments e
                 JOIN courses c ON c.id = e.course_id WHERE e.user_id = ? ORDER BY c.title ASC`,
                [userId]
            );

            const catalog = await query(
                `SELECT c.id, c.title, c.course_type, c.grade_level, IFNULL(c.like_count, 0) AS like_count,
                        LEFT(IFNULL(c.description,''), 220) AS desc_preview,
                        LEFT(IFNULL(c.description,''), 400) AS description,
                        CHAR_LENGTH(IFNULL(c.content,'')) AS content_length
                 FROM courses c
                 WHERE c.status = 'approved'
                 AND c.id NOT IN (SELECT course_id FROM enrollments WHERE user_id = ?)
                 AND IFNULL(c.course_type, 'single') <> 'master'
                 AND NOT EXISTS (
                     SELECT 1 FROM course_units cu
                     WHERE cu.child_course_id = c.id AND cu.is_draft = FALSE
                 )
                 ORDER BY IFNULL(c.like_count, 0) DESC, c.title ASC
                 LIMIT 250`,
                [userId]
            );

            // A test outline is an approved `courses` row like any other, so the
            // catalog has to be filtered by what it actually contains before the
            // model is allowed to name it.
            let recommendable = catalog;
            try {
                const ids = catalog.map((c) => Number(c.id)).filter(Boolean);
                const outlineRows = ids.length
                    ? await query(
                          `SELECT course_id, outline_json FROM course_outlines WHERE course_id IN (${ids
                              .map(() => '?')
                              .join(', ')})`,
                          ids
                      )
                    : [];
                const outlineById = new Map(outlineRows.map((r) => [Number(r.course_id), r.outline_json]));
                // Learners are recommended maps, never a bare course: a row needs a
                // real outline with a skill and at least three questions, and its
                // size travels with it so size can decide between two good fits.
                recommendable = catalog
                    .map((c) => {
                        const outline = outlineById.has(Number(c.id)) ? outlineById.get(Number(c.id)) : null;
                        const stats = courseQuality.outlineStats(outline);
                        return Object.assign({}, c, {
                            units: stats.units,
                            skills: stats.skills,
                            questions: stats.questions
                        });
                    })
                    .filter(
                        (c) =>
                            c.units > 0 &&
                            c.questions >= 3 &&
                            courseQuality.isRecommendableCourse(c, outlineById.get(Number(c.id)))
                    );
            } catch (err) {
                // No outline table, no outlines to recommend. Never fall back to a
                // bare course here: that is exactly what this filter exists for.
                recommendable = [];
                console.warn('Recommendation outline filter skipped:', err.message);
            }

            const quizRow = await query(
                `SELECT COUNT(*) AS total, SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct
                 FROM user_quiz_attempts WHERE user_id = ?`,
                [userId]
            );
            const totalQ = quizRow[0]?.total || 0;
            const correctQ = quizRow[0]?.correct || 0;

            let profileSummary = '';
            let learnerPrefs = {};
            let prof = [];
            try {
                prof = await query('SELECT summary_text, prefs FROM user_learning_profile WHERE user_id = ?', [userId]);
            } catch (_) {
                prof = await query('SELECT summary_text FROM user_learning_profile WHERE user_id = ?', [userId]);
            }
            if (prof.length && prof[0].summary_text) {
                profileSummary = String(prof[0].summary_text).slice(0, 1500);
            }
            if (prof.length && prof[0].prefs) {
                try {
                    learnerPrefs = typeof prof[0].prefs === 'string' ? JSON.parse(prof[0].prefs) : prof[0].prefs;
                } catch (_) {
                    learnerPrefs = {};
                }
            }

            // ---- grade gate -------------------------------------------------
            // The prompt asks the model to match the learner's grade. This is the
            // server-side veto that makes it true: a grade-8 learner can no longer
            // be handed AP Physics C, whatever the model decides.
            const learnerGrade = gradeGate.resolveLearnerGrade({
                message,
                declaredGrade: learnerPrefs && learnerPrefs.declared_grade
            });
            const gate = gradeGate.filterCatalog(recommendable, { grade: learnerGrade.grade, message });
            const visibleCatalog = gate.allowed;

            const historyRows = await query(
                `SELECT role, content FROM ai_tutor_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT 24`,
                [userId]
            );
            historyRows.reverse();

            const availableLines = visibleCatalog
                .map((c) => {
                    const g = c.grade_level != null ? `grade=${c.grade_level}` : 'grade=any';
                    const d = String(c.desc_preview || '').replace(/\s+/g, ' ').trim();
                    return `${c.id}: ${c.title} [${g}, ${Number(c.units) || 0} units, ${Number(c.skills) || 0} skills, ${Number(c.questions) || 0} questions, likes=${c.like_count || 0}] ${d ? `— ${d}` : ''}`;
                })
                .join('\n');
            const enrolledLines = enrolled.map((c) => `${c.id}: ${c.title}`).join('\n') || '(none)';

            const contextBlock = [
                `Enrolled courses:\n${enrolledLines}`,
                `Quiz attempts (all time): ${correctQ} correct of ${totalQ} recorded.`,
                courseTitle ? `Current course context: "${courseTitle}" (id ${courseId}).` : 'No specific course context.',
                profileSummary ? `Learning profile notes:\n${profileSummary}` : '',
                `AVAILABLE_COURSES (not enrolled; child units of masters are omitted — recommend the master instead; suggest ONLY from this list; include grade_level when matching):\n${availableLines || '(none available)'}`
            ]
                .filter(Boolean)
                .join('\n\n');

            // The last-resort model does not follow a chat so much as continue
            // one: handed alternating turns it writes "You:" / "Coach:" and
            // replays the transcript, scratchpad and all. So earlier turns travel
            // as an inert numbered recap inside a system turn and only ONE user
            // message follows — there is no exchange left for it to carry on.
            const earlier = [];
            for (const row of historyRows) {
                if (row.role !== 'user' && row.role !== 'assistant') continue;
                const cleaned = stripReasoningLeak(String(row.content || ''))
                    .replace(/\s+/g, ' ')
                    .trim();
                // A turn that was itself a leak (stored before this guard existed)
                // is dropped instead of being replayed back to the model.
                if (!cleaned) continue;
                earlier.push(`${row.role === 'user' ? 'Learner' : 'Tutor'}: ${cleaned.slice(0, 600)}`);
            }
            const recap = earlier.slice(-8);
            const recapBlock = recap.length
                ? `Earlier conversation, oldest first — background only, do not continue it:\n${recap
                      .map((line, i) => `${i + 1}. ${line}`)
                      .join('\n')}`
                : 'This is the first message in the conversation.';

            const messages = [
                { role: 'system', content: SOCRATIC_SYSTEM },
                {
                    role: 'system',
                    content: `Personalization context:\n${contextBlock}\n\n${recapBlock}`
                },
                {
                    // A weak model reads the most recent system turn hardest, so
                    // the change of topic is restated right above the request.
                    role: 'system',
                    content:
                        "The next message is the learner's latest request. Answer that one. If it names a different topic, subject or exam than the earlier turns, the earlier topic is finished - never go back to it. Write one message from the tutor to the learner: no speaker labels (\"You:\", \"Coach:\", \"User:\", \"Assistant:\"), no replay of the conversation, no notes to yourself, and do not repeat these instructions."
                },
                { role: 'user', content: message }
            ];

            let rawReply;
            try {
                rawReply = await aiChatCompletion(messages, {
                    max_tokens: 1800,
                    temperature: 0.35,
                    stop: TUTOR_STOP_SEQUENCES
                });
            } catch (e) {
                console.error('OpenRouter tutor error:', e.message);
                if (e.code === 'AI_NOT_CONFIGURED') {
                    return apiResponse(res, 503, 'Study coach is not configured on this server');
                }
                if (e.code === 'AI_RATE_LIMITED' || e.status === 429) {
                    return apiResponse(
                        res,
                        429,
                        'Study coach is temporarily rate-limited. Please wait a minute and try again.'
                    );
                }
                if (e.code === 'AI_MODEL_UNAVAILABLE' || e.status === 404) {
                    return apiResponse(
                        res,
                        503,
                        'Study coach model is temporarily unavailable. Please try again shortly.'
                    );
                }
                return apiResponse(res, 502, 'Study coach is temporarily unavailable. Please try again later.');
            }

            let { replyText, rawRecs, rawWidgets } = splitReplyAndPayloads(rawReply);
            let safeReply = guardSocraticReply(stripReasoningLeak(replyText));
            let recommendations = validateRecommendations(rawRecs, visibleCatalog);
            let widgets = validateWidgetSpecs(rawWidgets);

            // The latest message decides the subject, whatever the model answered.
            const latestFit = filterRecommendationsToLatest(recommendations, message, visibleCatalog);
            recommendations = latestFit.recommendations;

            // The model frequently names the outline in prose and leaves out the
            // JSON block, which is how a turn ends up saying "open it below" with
            // no card below. Recover what it actually named, and still run those
            // through the same subject veto the model's own picks face.
            if (!recommendations.length) {
                const named = recommendationFromText(replyText, visibleCatalog);
                if (named.length) {
                    const kept = filterRecommendationsToLatest(named, message, visibleCatalog).recommendations;
                    if (kept.length) recommendations = kept;
                }
            }

            // Geometry: never inject a canned figure the model did not choose
            if (isGeometryIntent(message)) {
                // Drop leftover AE=3/DF=2 template when the user asked something else
                if (!messageIsLegacyAmcRectProblem(message)) {
                    widgets = widgets.filter((w) => !isLegacyAmcRectWidget(w));
                }
            }

            if (wantsCourseRecommendation(message)) {
                const ranked = fallbackRecommendations(message, visibleCatalog, 3, learnerGrade.grade);
                // Only replace the model's picks when the heuristic actually found
                // a fit: an empty list must not erase a valid recommendation.
                if (ranked.length) recommendations = ranked;
                if (recommendations.length && !/veelearn (course|outline)|recommended (course|outline)|here are (a few )?(courses|outlines)|most liked/i.test(safeReply)) {
                    safeReply = `${safeReply}\n\nI picked the Veelearn outline whose size and questions best match what you asked for — open it below.`.trim();
                }
            }

            // Asked for a subject the catalog does not have: saying nothing about
            // it is better than answering the previous topic from history.
            if (latestFit.missingTopics.length) {
                const names = latestFit.missingTopics.join(' or ');
                if (!safeReply.toLowerCase().includes(latestFit.missingTopics[0])) {
                    safeReply = `Nothing in the catalog covers ${names} yet, so I cannot point you at an outline for it. Tell me what you want to practise — number sense, algebra, counting, geometry — and I will take you through a problem step by step.`;
                }
            }

            // A reply that was nothing but the model's notes is replaced, never shown.
            if (!safeReply) {
                safeReply = recommendations.length
                    ? 'Here are the Veelearn outlines that match what you just asked for — open one below.'
                    : 'I lost the thread of that one. Name the subject you want to learn and I will point you at the right outline.';
            }

            const widgetsJson = widgets.length ? JSON.stringify(widgets) : null;

            try {
                await query(
                    'INSERT INTO ai_tutor_messages (user_id, role, content, course_id, widgets_json) VALUES (?, ?, ?, ?, ?)',
                    [userId, 'user', message, courseId, null]
                );
                await query(
                    'INSERT INTO ai_tutor_messages (user_id, role, content, course_id, widgets_json) VALUES (?, ?, ?, ?, ?)',
                    [userId, 'assistant', safeReply, courseId, widgetsJson]
                );
            } catch (dbErr) {
                // Fallback if widgets_json column not yet migrated
                if (dbErr && /widgets_json|Unknown column/i.test(String(dbErr.message || dbErr))) {
                    try {
                        await query(
                            'INSERT INTO ai_tutor_messages (user_id, role, content, course_id) VALUES (?, ?, ?, ?)',
                            [userId, 'user', message, courseId]
                        );
                        await query(
                            'INSERT INTO ai_tutor_messages (user_id, role, content, course_id) VALUES (?, ?, ?, ?)',
                            [userId, 'assistant', safeReply, courseId]
                        );
                    } catch (dbErr2) {
                        console.error('ai_tutor_messages insert:', dbErr2);
                        return apiResponse(res, 500, 'Could not save conversation');
                    }
                } else {
                    console.error('ai_tutor_messages insert:', dbErr);
                    return apiResponse(res, 500, 'Could not save conversation');
                }
            }

            setImmediate(() => {
                maybeRefreshLearningProfile(userId).catch(() => {});
            });

            return apiResponse(res, 200, 'OK', {
                reply: safeReply,
                recommendations,
                widgets,
                sessionOffer: buildSessionOffer({ message, grade: learnerGrade.grade }),
                gradeGate: {
                    grade: learnerGrade.grade,
                    source: learnerGrade.source,
                    hidden: gate.blocked.length
                }
            });
        },

        async history(req, res) {
            const userId = req.user.id;
            let limit = parseInt(req.query.limit, 10);
            if (Number.isNaN(limit)) limit = 30;
            limit = Math.min(50, Math.max(1, limit));

            try {
                let rows;
                try {
                    rows = await query(
                        `SELECT id, role, content, course_id, widgets_json, created_at FROM ai_tutor_messages
                         WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
                        [userId, limit]
                    );
                } catch (colErr) {
                    if (/widgets_json|Unknown column/i.test(String(colErr.message || colErr))) {
                        rows = await query(
                            `SELECT id, role, content, course_id, created_at FROM ai_tutor_messages
                             WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`,
                            [userId, limit]
                        );
                    } else {
                        throw colErr;
                    }
                }
                rows.reverse();
                const data = rows.map((r) => ({
                    id: r.id,
                    role: r.role,
                    content: r.content,
                    course_id: r.course_id,
                    created_at: r.created_at,
                    widgets: parseWidgetsJsonColumn(r.widgets_json)
                }));
                return apiResponse(res, 200, 'OK', data);
            } catch (e) {
                console.error('ai tutor history:', e);
                return apiResponse(res, 500, 'Could not load history');
            }
        }
    };
}

module.exports = createAiTutorHandlers;
module.exports.splitReplyAndRecommendations = splitReplyAndRecommendations;
module.exports.splitReplyAndPayloads = splitReplyAndPayloads;
module.exports.stripReasoningLeak = stripReasoningLeak;
module.exports.cutTranscriptEcho = cutTranscriptEcho;
module.exports.recommendationFromText = recommendationFromText;
module.exports.TUTOR_STOP_SEQUENCES = TUTOR_STOP_SEQUENCES;
module.exports.filterRecommendationsToLatest = filterRecommendationsToLatest;
module.exports.validateWidgetSpecs = validateWidgetSpecs;
module.exports.wantsVisualization = wantsVisualization;
module.exports.autoFallbackWidgets = autoFallbackWidgets;
