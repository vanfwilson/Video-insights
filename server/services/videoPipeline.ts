/**
 * Video Pipeline API Integration
 *
 * Connects Video-insights to the video-pipeline-api at videos.aiautomationauthority.com
 * for Mac-side video processing (transcription, rendering, etc.)
 */

const VIDEO_PIPELINE_URL = process.env.VIDEO_PIPELINE_URL || 'https://videos.aiautomationauthority.com';
const VIDEO_PIPELINE_TOKEN = process.env.VIDEO_PIPELINE_TOKEN || '';

interface VideoPipelineJob {
  id: string;
  title: string;
  youtube_url?: string;
  source_url?: string;
  status: 'pending_download' | 'downloading' | 'transcribing' | 'analyzing' | 'pending_node_approval' |
          'rendering' | 'pending_metadata_approval' | 'ready_to_publish' | 'published' | 'error';
  company: string;
  duration_seconds?: number;
  created_at: string;
  updated_at: string;
}

interface CreateJobPayload {
  title: string;
  youtube_url?: string;
  source_url?: string;
  duration_seconds?: number;
  company: string;
  callback_url?: string;
}

interface JobNode {
  id: string;
  job_id: string;
  title: string;
  in_timecode: string;
  out_timecode: string;
  transcript_excerpt: string;
  youtube_ready: boolean;
}

interface JobCaption {
  id: string;
  job_id: string;
  language: string;
  srt_content: string;
}

interface JobMetadata {
  title: string;
  description: string;
  tags: string[];
  thumbnail_brief: string;
}

async function apiRequest<T>(
  method: string,
  path: string,
  body?: any
): Promise<T> {
  const response = await fetch(`${VIDEO_PIPELINE_URL}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${VIDEO_PIPELINE_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Video Pipeline API error: ${response.status} - ${errorText}`);
  }

  return response.json();
}

export async function createVideoPipelineJob(payload: CreateJobPayload): Promise<VideoPipelineJob> {
  return apiRequest<VideoPipelineJob>('POST', '/jobs/create', payload);
}

export async function getJob(jobId: string): Promise<VideoPipelineJob & { nodes?: JobNode[]; captions?: JobCaption[]; metadata?: JobMetadata }> {
  return apiRequest('GET', `/jobs/${jobId}`);
}

export async function listJobs(status?: string): Promise<VideoPipelineJob[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest('GET', `/jobs${query}`);
}

export async function deleteJob(jobId: string): Promise<{ success: boolean }> {
  return apiRequest('DELETE', `/jobs/${jobId}`);
}

export async function triggerAnalysis(jobId: string): Promise<{ success: boolean; nodes?: JobNode[] }> {
  return apiRequest('POST', `/jobs/${jobId}/analyze`);
}

export async function approveNodes(jobId: string, nodeIds: string[]): Promise<{ success: boolean }> {
  return apiRequest('POST', `/jobs/${jobId}/approve-nodes`, { node_ids: nodeIds });
}

export async function generateCaptions(jobId: string, languages?: string[]): Promise<{ success: boolean; captions?: JobCaption[] }> {
  return apiRequest('POST', `/jobs/${jobId}/generate-captions`, { languages: languages || ['en'] });
}

export async function generateMetadata(jobId: string): Promise<{ success: boolean; metadata?: JobMetadata }> {
  return apiRequest('POST', `/jobs/${jobId}/generate-metadata`);
}

export async function approveMetadata(jobId: string, metadata: Partial<JobMetadata>): Promise<{ success: boolean }> {
  return apiRequest('POST', `/jobs/${jobId}/approve-metadata`, metadata);
}

export async function getPresentationJson(jobId: string): Promise<any> {
  return apiRequest('GET', `/jobs/${jobId}/presentation-json`);
}

export async function importYoutubeTranscript(payload: {
  source_url: string;
  video_id: string;
  title: string;
  transcript_srt: string;
  company_id: string;
}): Promise<{ success: boolean; job_id?: string }> {
  return apiRequest('POST', '/youtube/import-transcript', payload);
}

type ProcessingStage = 'in_queue' | 'uploaded' | 'ready_to_publish' | 'published' | 'ready_for_clips';

export function mapPipelineStatusToProcessingStage(pipelineStatus: string): ProcessingStage {
  const mapping: Record<string, ProcessingStage> = {
    'pending_download': 'in_queue',
    'downloading': 'in_queue',
    'transcribing': 'uploaded',
    'analyzing': 'uploaded',
    'pending_node_approval': 'uploaded',
    'rendering': 'ready_to_publish',
    'pending_metadata_approval': 'ready_to_publish',
    'ready_to_publish': 'ready_to_publish',
    'published': 'published',
    'error': 'in_queue',
  };
  return mapping[pipelineStatus] || 'in_queue';
}

export function mapProcessingStageToPipelineStatus(stage: string): string | null {
  const mapping: Record<string, string> = {
    'in_queue': 'pending_download',
    'uploaded': 'transcribing',
    'ready_to_publish': 'ready_to_publish',
    'published': 'published',
    'ready_for_clips': 'published',
  };
  return mapping[stage] || null;
}

export const videoPipelineService = {
  createJob: createVideoPipelineJob,
  getJob,
  listJobs,
  deleteJob,
  triggerAnalysis,
  approveNodes,
  generateCaptions,
  generateMetadata,
  approveMetadata,
  getPresentationJson,
  importYoutubeTranscript,
  mapPipelineStatusToProcessingStage,
  mapProcessingStageToPipelineStatus,
};

export default videoPipelineService;
