import { openrouter } from "./openrouter";

const TRANSLATION_MODEL = process.env.OPENROUTER_TRANSLATION_MODEL || "deepseek/deepseek-chat";
const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 2000;

/**
 * Sleep helper
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Language name lookup for source languages
const SOURCE_LANG_NAMES: Record<string, string> = {
  "en-US": "American English",
  "en-GB": "British English",
  "en-AU": "Australian English",
  "en-CA": "Canadian English",
  "es-MX": "Mexican Spanish",
  "es-ES": "Castilian Spanish",
  "fr-CA": "Canadian French",
  "fr-FR": "French",
};

/**
 * Translate SRT caption content to target language with retry logic
 * Preserves SRT formatting (timestamps, indices)
 */
export async function translateSrt(
  srtContent: string,
  sourceLang: string,
  targetLang: string,
  targetLangName: string
): Promise<string> {
  const sourceLangName = SOURCE_LANG_NAMES[sourceLang] || sourceLang;
  console.log(`[Caption Translation] Translating from ${sourceLangName} (${sourceLang}) to ${targetLangName} (${targetLang})`);

  // Check if this is an English-to-English regional conversion
  const isEnglishToEnglish = sourceLang.startsWith("en-") && targetLang.startsWith("en-");

  let dialectInstructions = "";
  if (isEnglishToEnglish) {
    dialectInstructions = `
IMPORTANT - REGIONAL DIALECT CONVERSION:
This is a conversion between English dialects. You MUST:
- Change spelling to ${targetLangName} conventions (e.g., color→colour, favorite→favourite, organize→organise for UK/AU)
- Use ${targetLangName} vocabulary (e.g., truck→lorry, apartment→flat, elevator→lift for UK)
- Adjust idioms and expressions to be natural in ${targetLangName}
- Even if words seem the same, apply ALL regional spelling differences
`;
  }

  const prompt = `Convert/translate the following SRT subtitle file from ${sourceLangName} to ${targetLangName}.
${dialectInstructions}
CRITICAL RULES:
1. Keep ALL timestamp lines EXACTLY as-is (e.g., "00:00:01 --> 00:00:04")
2. Keep ALL sequence numbers EXACTLY as-is (1, 2, 3, etc.)
3. Keep ALL blank lines between subtitle blocks
4. ONLY translate/convert the text content lines
5. Maintain the exact same number of subtitle blocks
6. Do not add any commentary or explanations
7. Return ONLY the translated SRT content, nothing else

SRT Content:
${srtContent}`;

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`[Caption Translation] Attempt ${attempt}/${MAX_RETRIES} for ${targetLang}`);

      const response = await openrouter.chat.completions.create({
        model: TRANSLATION_MODEL,
        messages: [
          {
            role: "system",
            content: "You are a professional subtitle translator. Translate SRT files accurately while preserving all formatting."
          },
          {
            role: "user",
            content: prompt
          }
        ],
        temperature: 0.3,
        max_tokens: 16000,
      });

      const translatedContent = response.choices[0]?.message?.content || "";

      // Clean up any markdown code blocks that might be in the response
      let cleaned = translatedContent.trim();
      if (cleaned.startsWith("```")) {
        cleaned = cleaned.replace(/^```(?:srt)?\n?/, "").replace(/\n?```$/, "");
      }

      console.log(`[Caption Translation] Translation complete: ${cleaned.length} characters`);
      return cleaned;

    } catch (error: any) {
      lastError = error;
      console.error(`[Caption Translation] Attempt ${attempt} failed for ${targetLang}:`, error.message || error);

      if (attempt < MAX_RETRIES) {
        const delayMs = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1); // Exponential backoff
        console.log(`[Caption Translation] Retrying in ${delayMs}ms...`);
        await sleep(delayMs);
      }
    }
  }

  // All retries exhausted
  throw lastError || new Error(`Translation failed after ${MAX_RETRIES} attempts`);
}

/**
 * Translate plain text content (non-SRT)
 */
export async function translateText(
  textContent: string,
  sourceLang: string,
  targetLang: string,
  targetLangName: string
): Promise<string> {
  console.log(`[Text Translation] Translating from ${sourceLang} to ${targetLang}`);

  const response = await openrouter.chat.completions.create({
    model: TRANSLATION_MODEL,
    messages: [
      {
        role: "system",
        content: "You are a professional translator. Translate the text accurately and naturally."
      },
      {
        role: "user",
        content: `Translate the following text from ${sourceLang} to ${targetLangName}. Return ONLY the translated text, nothing else.\n\nText:\n${textContent}`
      }
    ],
    temperature: 0.3,
    max_tokens: 16000,
  });

  return response.choices[0]?.message?.content?.trim() || "";
}
