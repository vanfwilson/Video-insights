import OpenAI from "openai";

// OpenRouter client - compatible with OpenAI SDK
// Falls back to OPENAI_API_KEY if OPENROUTER_API_KEY is not set
export const openrouter = new OpenAI({
  apiKey: process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY,
  baseURL: "https://openrouter.ai/api/v1",
  defaultHeaders: {
    "HTTP-Referer": process.env.APP_URL || "https://video-studio.askstephen.ai",
    "X-Title": "Video Studio AI",
  },
});

// Default model for SWOT analysis - configurable via env var
// DeepSeek V3 is accurate, cheap ($0.14/1M input), and doesn't hallucinate
export const SWOT_MODEL = process.env.OPENROUTER_SWOT_MODEL || "deepseek/deepseek-chat";

/**
 * Generate an image using OpenRouter's Gemini 2.5 Flash Image model (Nano Banana).
 * Free and open source model for image generation.
 */
export async function generateImageWithOpenRouter(prompt: string): Promise<string> {
  console.log(`[OpenRouter Image] Generating with Gemini 2.5 Flash Image (Nano Banana)...`);
  console.log(`[OpenRouter Image] Prompt: ${prompt.substring(0, 100)}...`);

  // Must include modalities: ["image", "text"] to get actual image generation
  // See: https://openrouter.ai/docs/guides/overview/multimodal/image-generation
  const response = await openrouter.chat.completions.create({
    model: "google/gemini-2.5-flash-image",
    messages: [
      {
        role: "user",
        content: `Create a YouTube thumbnail image:

${prompt}

TEXT RENDERING INSTRUCTIONS:
1. TEXT OVERLAY (if specified): Render in LARGE, BOLD, white or yellow block letters with dark outline/shadow. Position prominently - upper left or center. This is the main attention-grabbing text.

2. SUBTITLE (if specified): Render in SMALLER text below the main TEXT OVERLAY. Use white text with dark outline. This explains the main hook in more detail.

Example layout:
   "DELEGATE OR DIE" (large, bold)
   "What Nobody Tells You About Delegation..." (smaller, below)

--ar 16:9`
      }
    ],
    // @ts-ignore - OpenRouter extension for image generation
    modalities: ["image", "text"],
    // @ts-ignore - OpenRouter extension for image config
    image_config: {
      aspect_ratio: "16:9",
      image_size: "1K"
    }
  });

  const message = response.choices[0]?.message;

  // Check for images array in the response (OpenRouter format)
  // @ts-ignore - images is an OpenRouter extension
  if (message?.images && Array.isArray(message.images) && message.images.length > 0) {
    // @ts-ignore
    const imageData = message.images[0];

    // Handle { type: "image_url", image_url: { url: "data:image/png;base64,..." } }
    if (imageData?.image_url?.url) {
      const url = imageData.image_url.url;
      const base64Match = url.match(/data:image\/[^;]+;base64,(.+)/);
      if (base64Match) {
        console.log(`[OpenRouter Image] Successfully got base64 from images array`);
        return base64Match[1];
      }
    }

    // Handle direct base64 string
    if (typeof imageData === 'string' && /^[A-Za-z0-9+/=]{100,}$/.test(imageData)) {
      console.log(`[OpenRouter Image] Successfully got raw base64 from images array`);
      return imageData;
    }
  }

  // Fallback: Check content for base64 or URL
  if (message?.content) {
    const content = message.content;

    // Check if it's a data URL with base64
    const dataUrlMatch = content.match(/data:image\/[^;]+;base64,([A-Za-z0-9+/=]+)/);
    if (dataUrlMatch) {
      console.log(`[OpenRouter Image] Got base64 data URL from content`);
      return dataUrlMatch[1];
    }

    // Check if content is raw base64
    if (/^[A-Za-z0-9+/=]{100,}$/.test(content.trim())) {
      console.log(`[OpenRouter Image] Got raw base64 from content`);
      return content.trim();
    }

    // Check if it's a URL to an image
    const urlMatch = content.match(/https?:\/\/[^\s"']+\.(png|jpg|jpeg|webp)/i);
    if (urlMatch) {
      console.log(`[OpenRouter Image] Got image URL, downloading...`);
      const axios = (await import('axios')).default;
      const imgResponse = await axios.get(urlMatch[0], { responseType: 'arraybuffer' });
      return Buffer.from(imgResponse.data).toString('base64');
    }
  }

  console.error(`[OpenRouter Image] Unexpected response:`, JSON.stringify(response).substring(0, 500));
  throw new Error("No image data found in OpenRouter response");
}

// Available OpenRouter models for different use cases
// These can be stored in company profiles for per-business customization
export const OPENROUTER_MODELS = {
  // Free / Very Cheap - Good for simple tasks
  free: [
    {
      id: "meta-llama/llama-3.3-70b-instruct",
      name: "Llama 3.3 70B",
      cost: "FREE tier available",
      useCase: "General purpose, good accuracy, open source",
      bestFor: ["general", "coding", "analysis"],
    },
    {
      id: "qwen/qwen-2.5-72b-instruct",
      name: "Qwen 2.5 72B",
      cost: "FREE tier available",
      useCase: "Very grounded, admits uncertainty, multilingual",
      bestFor: ["verification", "translation", "analysis"],
    },
    {
      id: "google/gemma-2-27b-it",
      name: "Gemma 2 27B",
      cost: "FREE",
      useCase: "Fast, efficient, good for simple tasks",
      bestFor: ["simple", "fast", "summarization"],
    },
  ],

  // Budget - Under $0.50/1M tokens
  budget: [
    {
      id: "deepseek/deepseek-chat",
      name: "DeepSeek V3",
      cost: "$0.14/$0.28 per 1M",
      useCase: "Best value - accurate, fast, doesn't hallucinate",
      bestFor: ["verification", "analysis", "coding", "general"],
      recommended: true,
    },
    {
      id: "google/gemini-flash-1.5",
      name: "Gemini Flash 1.5",
      cost: "$0.075/$0.30 per 1M",
      useCase: "Very fast, grounded, good for quick tasks",
      bestFor: ["fast", "summarization", "simple"],
    },
    {
      id: "anthropic/claude-3-haiku",
      name: "Claude 3 Haiku",
      cost: "$0.25/$1.25 per 1M",
      useCase: "Won't hallucinate, admits uncertainty, safe",
      bestFor: ["verification", "safe", "customer-facing"],
    },
    {
      id: "mistralai/mistral-small-24b-instruct-2501",
      name: "Mistral Small",
      cost: "$0.10/$0.30 per 1M",
      useCase: "Fast reasoning, good for structured outputs",
      bestFor: ["json", "structured", "fast"],
    },
  ],

  // Mid-tier - $0.50-$3/1M tokens
  midTier: [
    {
      id: "deepseek/deepseek-r1",
      name: "DeepSeek R1",
      cost: "$0.55/$2.19 per 1M",
      useCase: "Deep reasoning, shows thinking process",
      bestFor: ["complex-reasoning", "math", "research"],
    },
    {
      id: "anthropic/claude-3.5-sonnet",
      name: "Claude 3.5 Sonnet",
      cost: "$3/$15 per 1M",
      useCase: "Best overall quality, excellent for complex tasks",
      bestFor: ["complex", "coding", "writing", "analysis"],
    },
    {
      id: "openai/gpt-4o-mini",
      name: "GPT-4o Mini",
      cost: "$0.15/$0.60 per 1M",
      useCase: "Reliable, well-tested, good all-around",
      bestFor: ["general", "reliable", "tested"],
    },
  ],

  // Premium - Best quality, higher cost
  premium: [
    {
      id: "anthropic/claude-3.5-opus",
      name: "Claude 3.5 Opus",
      cost: "$15/$75 per 1M",
      useCase: "Highest quality for complex analysis",
      bestFor: ["complex", "research", "critical"],
    },
    {
      id: "openai/gpt-4o",
      name: "GPT-4o",
      cost: "$2.50/$10 per 1M",
      useCase: "Strong multimodal, good for varied tasks",
      bestFor: ["multimodal", "general", "reliable"],
    },
  ],
} as const;

// Get model info by ID
export function getModelInfo(modelId: string) {
  const allModels = [
    ...OPENROUTER_MODELS.free,
    ...OPENROUTER_MODELS.budget,
    ...OPENROUTER_MODELS.midTier,
    ...OPENROUTER_MODELS.premium,
  ];
  return allModels.find(m => m.id === modelId);
}

export interface VerifiedSwotItem {
  text: string;
  source: string;
  sourceUrl?: string;
  confidence: "low" | "medium" | "high";
  reasoning?: string;
}

export interface SwotAnalysisResult {
  strengths: VerifiedSwotItem[];
  weaknesses: VerifiedSwotItem[];
  opportunities: VerifiedSwotItem[];
  threats: VerifiedSwotItem[];
  summary: string;
  sources: Array<{
    url: string;
    title: string;
    description: string;
    accessedAt: string;
  }>;
  verificationNotes: string;
}

/**
 * Generate a verified SWOT analysis using configurable model (default: DeepSeek V3)
 * The model will provide source verification and confidence levels
 */
export async function generateVerifiedSwotAnalysis(
  businessName: string,
  businessType: string,
  address: string,
  city?: string,
  state?: string,
  keyword?: string,
  existingLeadsData?: any[]
): Promise<SwotAnalysisResult> {
  const location = [city, state].filter(Boolean).join(", ") || address;

  const leadsContext = existingLeadsData?.length
    ? `\n\nExisting research data from local business analysis:\n${JSON.stringify(existingLeadsData.slice(0, 10), null, 2)}`
    : "";

  const prompt = `You are a business analyst conducting a SWOT analysis for a local business. Your task is to provide a thorough, well-researched analysis with verifiable sources.

BUSINESS INFORMATION:
- Name: ${businessName}
- Industry/Type: ${keyword || businessType}
- Location: ${location}
${leadsContext}

IMPORTANT INSTRUCTIONS:
1. For each SWOT item, provide a source that can be verified (industry reports, market data, local business statistics, etc.)
2. Include URLs where possible - use real, verifiable sources like:
   - IBISWorld for industry statistics
   - Bureau of Labor Statistics for employment data
   - Census.gov for demographic data
   - Local Chamber of Commerce data
   - Industry association reports
   - Yelp/Google Business insights (general patterns)
3. Rate your confidence level for each item based on source reliability
4. Provide reasoning for how you arrived at each conclusion

Return a JSON object with this exact structure:
{
  "strengths": [
    {
      "text": "Description of the strength",
      "source": "Source name or description",
      "sourceUrl": "https://verifiable-url.com or null if not available",
      "confidence": "high" | "medium" | "low",
      "reasoning": "Brief explanation of why this is a strength"
    }
  ],
  "weaknesses": [same structure as strengths],
  "opportunities": [same structure as strengths],
  "threats": [same structure as strengths],
  "summary": "Executive summary of the analysis (2-3 paragraphs)",
  "sources": [
    {
      "url": "https://source-url.com",
      "title": "Source Title",
      "description": "Brief description of what this source provides",
      "accessedAt": "2026-01-22"
    }
  ],
  "verificationNotes": "Notes about the verification process and any limitations"
}

Provide 3-5 items for each SWOT category. Focus on actionable insights specific to this business type and location.`;

  const completion = await openrouter.chat.completions.create({
    model: SWOT_MODEL,
    messages: [
      {
        role: "user",
        content: prompt,
      },
    ],
    temperature: 0.7,
    max_tokens: 4000,
  });

  const responseText = completion.choices[0]?.message?.content || "{}";

  // Extract JSON from response (DeepSeek R1 may include reasoning text before JSON)
  const jsonMatch = responseText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error("Failed to parse SWOT analysis response");
  }

  const result = JSON.parse(jsonMatch[0]) as SwotAnalysisResult;

  // Ensure all required fields exist
  return {
    strengths: result.strengths || [],
    weaknesses: result.weaknesses || [],
    opportunities: result.opportunities || [],
    threats: result.threats || [],
    summary: result.summary || "",
    sources: result.sources || [],
    verificationNotes: result.verificationNotes || "",
  };
}
