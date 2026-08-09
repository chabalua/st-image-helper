import { findStoryParagraphSpans } from './story-paragraphs.js';

const IMAGES_CONTAINER_RE = /<images\b[^>]*>([\s\S]*?)<\/images>/gi;
const IMAGE_BLOCK_RE = /<image\b[^>]*>([\s\S]*?)<\/image>/gi;
const CHARACTER_RE = /<character_(\d+)\b[^>]*>([\s\S]*?)<\/character_\1>/gi;

/**
 * Parse the XML image envelope emitted by current st-chatu8 context presets.
 * Planning and Tag_think are deliberately ignored; only prompt-bearing fields
 * are allowed to reach an IMG_GEN block.
 */
export function parseStChatu8ImageResponse(content, options = {}) {
    const source = String(content || '');
    const containers = [...source.matchAll(IMAGES_CONTAINER_RE)];
    if (containers.length === 0) {
        return {
            found: false,
            insertions: [],
            warnings: [],
        };
    }

    // st-chatu8 itself treats the last complete <images> envelope as canonical.
    // This avoids parsing format examples echoed before the actual answer.
    const container = containers.at(-1)?.[1] || '';
    const blocks = [...container.matchAll(IMAGE_BLOCK_RE)];
    const paragraphResolver = createParagraphResolver(options.sourceText);
    const insertions = [];
    const warnings = [];

    for (let index = 0; index < blocks.length; index += 1) {
        const body = blocks[index][1] || '';
        const sourceAnchor = readTag(body, 'regex');
        const prompt = extractPromptBody(body);
        if (!prompt) {
            warnings.push({
                code: 'CHATU8_IMAGE_WITHOUT_PROMPT',
                message: `Bỏ qua <image> ${index + 1} vì thiếu nội dung <prompts>.`,
            });
            continue;
        }

        const afterParagraph = paragraphResolver(sourceAnchor);
        if (sourceAnchor && afterParagraph === null) {
            warnings.push({
                code: 'CHATU8_REGEX_ANCHOR_NOT_FOUND',
                message: `Không tìm thấy vị trí <regex> của ảnh ${index + 1}; sẽ gắn vào đoạn cuối.`,
            });
        }
        insertions.push({
            afterParagraph,
            sourceAnchor,
            prompt,
            negativePrompt: '',
            overrides: parseSizeOverrides(readTag(body, 'size')),
        });
    }

    return {
        found: true,
        insertions,
        warnings,
        imageBlockCount: blocks.length,
    };
}

function extractPromptBody(imageBody) {
    const prompts = readTag(imageBody, 'prompts', { preserveMarkup: true });
    if (prompts) {
        const scene = cleanPromptText(readTag(prompts, 'scene_composition'));
        const characters = [];
        for (const match of prompts.matchAll(CHARACTER_RE)) {
            const number = match[1];
            const body = match[2] || '';
            const prompt = cleanPromptText(readTag(body, 'prompt'));
            const centers = cleanPromptText(readTag(body, 'centers'));
            const uc = cleanPromptText(readTag(body, 'uc'));
            if (prompt || centers) {
                characters.push(`Character ${number} Prompt:${prompt}${centers ? `|centers:${centers}` : ''};`);
            }
            if (uc) characters.push(`Character ${number} UC:${uc};`);
        }
        if (scene || characters.length > 0) {
            return [
                scene ? `Scene Composition:${scene};` : '',
                ...characters,
            ].filter(Boolean).join('\n').trim();
        }
        return cleanPromptText(prompts);
    }

    const legacy = /image###([\s\S]*?)###/i.exec(imageBody)?.[1];
    if (legacy) return cleanPromptText(legacy);

    const wrapped = /\[IMG_GEN\]([\s\S]*?)\[\/IMG_GEN\]/i.exec(imageBody)?.[1];
    return wrapped ? wrapped.trim() : '';
}

function readTag(source, name, options = {}) {
    const escaped = escapeRegExp(name);
    const match = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i').exec(source);
    if (!match) return '';
    return options.preserveMarkup ? match[1].trim() : cleanPromptText(match[1]);
}

function cleanPromptText(value) {
    return decodeBasicEntities(String(value || '')
        .replace(/<\/?(?:thinking|think|Tag_think)\b[^>]*>/gi, '')
        .replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
}

function parseSizeOverrides(value) {
    const match = /(\d{2,5})\s*[x×]\s*(\d{2,5})/i.exec(String(value || ''));
    if (!match) return {};
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width < 64 || height < 64 || width > 8192 || height > 8192) return {};
    return { width, height };
}

function createParagraphResolver(sourceText) {
    const paragraphs = findStoryParagraphSpans(sourceText)
        .map(value => normalizeAnchor(value.text))
        .filter(Boolean);
    let cursor = 0;
    return (anchor) => {
        const needle = normalizeAnchor(anchor);
        if (!needle || paragraphs.length === 0) return null;
        for (let offset = 0; offset < paragraphs.length; offset += 1) {
            const index = (cursor + offset) % paragraphs.length;
            if (paragraphs[index].includes(needle) || needle.includes(paragraphs[index])) {
                cursor = Math.min(index + 1, paragraphs.length - 1);
                return index + 1;
            }
        }
        return null;
    };
}

function normalizeAnchor(value) {
    return decodeBasicEntities(String(value || ''))
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function decodeBasicEntities(value) {
    return value
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', '\u0027');
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
