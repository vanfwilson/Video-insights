/**
 * CouncilForge RAG Integration
 *
 * Connects Video-insights to the CouncilForge pgvector database
 * for semantic search over YouTube video transcripts and other KB content.
 *
 * Architecture:
 * - CouncilForge Postgres + pgvector on 72.x Docker
 * - pg-api HTTP proxy at councilforge-pg.aiautomationauthority.com
 * - Embedding model: @cf/baai/bge-large-en-v1.5 (1024 dimensions)
 * - Tables: rag_sources, rag_chunks, marketing_ops.video_transcript_chunks
 */

const COUNCILFORGE_PG_API_URL = process.env.COUNCILFORGE_PG_API_URL || 'https://councilforge-pg.aiautomationauthority.com';
const COUNCILFORGE_WEBHOOK_KEY = process.env.COUNCILFORGE_WEBHOOK_KEY || '';
const CHATBOT_RAG_URL = process.env.CHATBOT_RAG_URL || 'https://chat.aiautomationauthority.com';
const CHATBOT_RAG_TOKEN = process.env.CHATBOT_RAG_ADMIN_TOKEN || '';

interface RagChunk {
  id: string;
  source_id: string;
  content: string;
  metadata: {
    company_id?: string;
    source_type?: string;
    youtube_video_id?: string;
    youtube_url?: string;
    title?: string;
    category?: string;
    tags?: string[];
    start_time?: number;
    end_time?: number;
  };
  similarity?: number;
}

interface RagSource {
  id: string;
  source_type: string;
  source_url?: string;
  title?: string;
  metadata: Record<string, any>;
  created_at: string;
}

interface SemanticSearchResult {
  chunks: RagChunk[];
  sources: RagSource[];
  query: string;
  total: number;
}

interface VideoTranscriptChunk {
  id: string;
  video_id: string;
  youtube_video_id?: string;
  content: string;
  start_time: number;
  end_time: number;
  similarity?: number;
}

async function pgApiRequest<T>(
  method: string,
  path: string,
  body?: any
): Promise<T> {
  const response = await fetch(`${COUNCILFORGE_PG_API_URL}${path}`, {
    method,
    headers: {
      'X-CouncilForge-Key': COUNCILFORGE_WEBHOOK_KEY,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`CouncilForge pg-api error: ${response.status} - ${errorText}`);
  }

  return response.json();
}

async function chatbotRagRequest<T>(
  method: string,
  path: string,
  body?: any
): Promise<T> {
  const response = await fetch(`${CHATBOT_RAG_URL}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${CHATBOT_RAG_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Chatbot RAG error: ${response.status} - ${errorText}`);
  }

  return response.json();
}

/**
 * Semantic search across CouncilForge RAG knowledge base
 * Uses the chatbot-rag service which handles embedding generation and vector search
 */
export async function semanticSearch(
  query: string,
  options: {
    companyId?: string;
    category?: string;
    tags?: string[];
    sourceType?: string;
    limit?: number;
  } = {}
): Promise<SemanticSearchResult> {
  const { companyId = 'patching', category, tags, sourceType, limit = 10 } = options;

  try {
    const result = await chatbotRagRequest<any>('POST', '/api/search', {
      query,
      company_id: companyId,
      category,
      tags,
      source_type: sourceType,
      limit,
    });

    return {
      chunks: result.chunks || [],
      sources: result.sources || [],
      query,
      total: result.total || 0,
    };
  } catch (error) {
    console.error('Semantic search error:', error);
    return { chunks: [], sources: [], query, total: 0 };
  }
}

/**
 * Search specifically for YouTube video transcript chunks
 * Filters by source_type = 'youtube' or 'youtube_srt'
 */
export async function searchYoutubeTranscripts(
  query: string,
  options: {
    companyId?: string;
    youtubeVideoId?: string;
    limit?: number;
  } = {}
): Promise<VideoTranscriptChunk[]> {
  const { companyId, youtubeVideoId, limit = 10 } = options;

  try {
    const result = await semanticSearch(query, {
      companyId,
      sourceType: 'youtube_srt',
      limit,
    });

    return result.chunks
      .filter(chunk => {
        if (youtubeVideoId && chunk.metadata.youtube_video_id !== youtubeVideoId) {
          return false;
        }
        return true;
      })
      .map(chunk => ({
        id: chunk.id,
        video_id: chunk.source_id,
        youtube_video_id: chunk.metadata.youtube_video_id,
        content: chunk.content,
        start_time: chunk.metadata.start_time || 0,
        end_time: chunk.metadata.end_time || 0,
        similarity: chunk.similarity,
      }));
  } catch (error) {
    console.error('YouTube transcript search error:', error);
    return [];
  }
}

/**
 * Get all sources for a specific company from CouncilForge
 */
export async function listSources(companyId: string): Promise<RagSource[]> {
  try {
    const result = await pgApiRequest<{ sources: RagSource[] }>(
      'GET',
      `/rag/sources?company_id=${encodeURIComponent(companyId)}`
    );
    return result.sources || [];
  } catch (error) {
    console.error('List sources error:', error);
    return [];
  }
}

/**
 * Get YouTube videos that have been indexed in CouncilForge
 */
export async function listIndexedYoutubeVideos(companyId?: string): Promise<RagSource[]> {
  try {
    const sources = await listSources(companyId || 'threea');
    return sources.filter(s =>
      s.source_type === 'youtube' ||
      s.source_type === 'youtube_srt' ||
      s.source_type === 'video'
    );
  } catch (error) {
    console.error('List indexed videos error:', error);
    return [];
  }
}

/**
 * Ingest a video transcript into CouncilForge RAG
 * This allows Video-insights to contribute transcripts to the shared KB
 */
export async function ingestTranscript(
  transcript: string,
  metadata: {
    companyId: string;
    title: string;
    sourceUrl?: string;
    youtubeVideoId?: string;
    youtubeUrl?: string;
    category?: string;
    tags?: string[];
  }
): Promise<{ success: boolean; sourceId?: string; chunks?: number }> {
  try {
    const result = await chatbotRagRequest<any>('POST', '/api/ingest', {
      content: transcript,
      company_id: metadata.companyId,
      title: metadata.title,
      source_url: metadata.sourceUrl || metadata.youtubeUrl,
      source_type: metadata.youtubeVideoId ? 'youtube_srt' : 'text',
      metadata: {
        youtube_video_id: metadata.youtubeVideoId,
        youtube_url: metadata.youtubeUrl,
        category: metadata.category,
        tags: metadata.tags,
      },
    });

    return {
      success: true,
      sourceId: result.source_id,
      chunks: result.chunks_created,
    };
  } catch (error) {
    console.error('Ingest transcript error:', error);
    return { success: false };
  }
}

/**
 * Ask a question using RAG - returns AI-generated answer with source citations
 */
export async function askQuestion(
  question: string,
  options: {
    companyId?: string;
    category?: string;
    youtubeOnly?: boolean;
  } = {}
): Promise<{
  answer: string;
  sources: Array<{ title: string; url?: string; excerpt: string }>;
}> {
  const { companyId = 'patching', category, youtubeOnly } = options;

  try {
    const result = await chatbotRagRequest<any>('POST', '/api/chat', {
      message: question,
      company_id: companyId,
      category,
      source_type: youtubeOnly ? 'youtube_srt' : undefined,
    });

    return {
      answer: result.response || result.answer || '',
      sources: (result.sources || []).map((s: any) => ({
        title: s.title || 'Unknown',
        url: s.source_url || s.youtube_url,
        excerpt: s.content?.substring(0, 200) || '',
      })),
    };
  } catch (error) {
    console.error('Ask question error:', error);
    return { answer: 'Unable to retrieve answer', sources: [] };
  }
}

/**
 * Sync a Video-insights video to CouncilForge KB
 * Call this when a video's transcript is extracted
 */
export async function syncVideoToCouncilForge(video: {
  id: number;
  title: string;
  transcript?: string;
  youtubeId?: string;
  youtubeUrl?: string;
  tags?: string;
  categoryName?: string;
}): Promise<{ success: boolean; message: string }> {
  if (!video.transcript) {
    return { success: false, message: 'No transcript available' };
  }

  try {
    const result = await ingestTranscript(video.transcript, {
      companyId: 'threea', // Default company
      title: video.title,
      youtubeVideoId: video.youtubeId,
      youtubeUrl: video.youtubeUrl,
      category: video.categoryName,
      tags: video.tags?.split(',').map(t => t.trim()),
    });

    if (result.success) {
      return {
        success: true,
        message: `Synced to CouncilForge: ${result.chunks} chunks created`,
      };
    }
    return { success: false, message: 'Ingest failed' };
  } catch (error: any) {
    return { success: false, message: error.message };
  }
}

export const councilforgeRagService = {
  semanticSearch,
  searchYoutubeTranscripts,
  listSources,
  listIndexedYoutubeVideos,
  ingestTranscript,
  askQuestion,
  syncVideoToCouncilForge,
};

export default councilforgeRagService;
