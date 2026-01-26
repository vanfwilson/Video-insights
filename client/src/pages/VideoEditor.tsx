import { useEffect, useState } from "react";
import { useRoute, useLocation } from "wouter";
import {
  useVideo,
  useVideoStatus,
  useUpdateVideo,
  useGenerateMetadata,
  useGenerateThumbnail,
  usePublishVideo,
  usePublishInfo,
  useAnalyzeContentStart,
  useAnalyzeContentEnd,
  useSaveTrimTimes,
  useSuggestClips,
  useCreateClip,
  useApplyTrim,
  useApplyCut,
  useVideoOperations,
  useUndoOperation,
  useRetranscribe,
  type ClipSuggestion
} from "@/hooks/use-videos";
import { useProcessing } from "@/components/ProcessingOverlay";
import { useCutProgress } from "@/components/CutProgressToast";
import { useAuth } from "@/hooks/use-auth";
import { StatusBadge } from "@/components/StatusBadge";
import { useToast } from "@/hooks/use-toast";
import {
  Loader2, Wand2, Youtube, Save, ArrowLeft, Image as ImageIcon,
  Lock, Globe, EyeOff, CheckCircle2, RefreshCw, Scissors, Sparkles, Clock,
  Shield, AlertTriangle, Film, Play, ExternalLink, Undo2, History, Languages
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/ui/button";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type { ConfidentialityCheck } from "@shared/schema";

// Editable segment card for confidentiality checks
function SegmentCard({
  segment: seg,
  idx,
  isResolved,
  isIgnored,
  isPending,
  onUpdate,
  isUpdating,
  onApplyCutNow,
  isApplyingCut,
  cutInProgress
}: {
  segment: any;
  idx: number;
  isResolved: boolean;
  isIgnored: boolean;
  isPending: boolean;
  onUpdate: (segmentId: string, data: { resolutionStatus?: string; resolutionNote?: string; startTime?: string; endTime?: string }) => void;
  isUpdating: boolean;
  onApplyCutNow?: (segmentId: string, startTime: string, endTime: string) => void;
  isApplyingCut?: boolean;
  cutInProgress?: boolean;
}) {
  const [editStartTime, setEditStartTime] = useState(seg.startTime || "");
  const [editEndTime, setEditEndTime] = useState(seg.endTime || "");

  // Sync local state when segment data updates from server
  useEffect(() => {
    setEditStartTime(seg.startTime || "");
    setEditEndTime(seg.endTime || "");
  }, [seg.startTime, seg.endTime]);

  // Track if times have changed from the saved values
  const hasTimeChanges = editStartTime !== (seg.startTime || "") || editEndTime !== (seg.endTime || "");

  return (
    <div
      className={cn(
        "p-3 rounded-lg border text-sm",
        isResolved ? "bg-green-50 border-green-200" :
        isIgnored ? "bg-slate-50 border-slate-200" :
        seg.severity === "high" ? "bg-red-50 border-red-200" :
        seg.severity === "medium" ? "bg-amber-50 border-amber-200" :
        "bg-blue-50 border-blue-200"
      )}
    >
      {/* Row 1: Risk level, category, confidence */}
      <div className="flex items-center gap-2 flex-wrap">
        <Badge
          variant={seg.severity === "high" ? "destructive" : "secondary"}
          className={cn(
            "text-xs capitalize",
            seg.severity === "medium" && "bg-amber-100 text-amber-800"
          )}
        >
          {seg.severity}
        </Badge>
        <Badge variant="outline" className="text-xs capitalize">
          {seg.category?.replace("_", " ")}
        </Badge>
        <span className="text-xs text-slate-400">
          {Math.round((seg.confidence || 0) * 100)}% confidence
        </span>
      </div>

      {/* Row 2: Editable start/end times + Update button */}
      <div className="flex items-center gap-2 mt-2 flex-wrap">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={editStartTime}
            onChange={(e) => setEditStartTime(e.target.value)}
            placeholder="00:00:00"
            className="w-24 px-2 py-1 text-xs font-mono border border-slate-200 rounded focus:border-primary focus:ring-1 focus:ring-primary/20 outline-none bg-white"
          />
          <span className="text-slate-400">→</span>
          <input
            type="text"
            value={editEndTime}
            onChange={(e) => setEditEndTime(e.target.value)}
            placeholder="00:00:00"
            className="w-24 px-2 py-1 text-xs font-mono border border-slate-200 rounded focus:border-primary focus:ring-1 focus:ring-primary/20 outline-none bg-white"
          />
        </div>
        {hasTimeChanges && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100"
            onClick={() => onUpdate(seg.id, {
              startTime: editStartTime,
              endTime: editEndTime
            })}
            disabled={isUpdating}
          >
            {isUpdating ? <Loader2 className="w-3 h-3 animate-spin" /> : "Save Times"}
          </Button>
        )}
        {hasTimeChanges && (
          <span className="text-xs text-blue-600">← Click to save adjusted times</span>
        )}
      </div>

      {/* Row 3: Reason/description */}
      <p className={cn("mt-2", isResolved ? "text-slate-400 line-through" : "text-slate-700")}>{seg.reason}</p>

      {/* Resolved banner */}
      {isResolved && (
        <div className="flex items-center gap-2 mt-3 p-2 bg-green-100 border border-green-300 rounded-lg">
          <CheckCircle2 className="w-4 h-4 text-green-600" />
          <span className="text-sm font-medium text-green-700">Segment cut - issue resolved</span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto h-6 text-xs text-slate-500"
            onClick={() => onUpdate(seg.id, {
              resolutionStatus: "pending",
              resolutionNote: ""
            })}
            disabled={isUpdating}
          >
            Undo
          </Button>
        </div>
      )}

      {/* Ignored banner */}
      {isIgnored && (
        <div className="flex items-center gap-2 mt-3 p-2 bg-slate-100 border border-slate-300 rounded-lg">
          <span className="text-sm font-medium text-slate-600">Marked safe to publish</span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto h-6 text-xs text-slate-500"
            onClick={() => onUpdate(seg.id, {
              resolutionStatus: "pending",
              resolutionNote: ""
            })}
            disabled={isUpdating}
          >
            Undo
          </Button>
        </div>
      )}

      {/* Row 4: Action buttons - only show if pending */}
      {isPending && (
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-slate-200 flex-wrap">
          {/* Cut Now - applies immediately */}
          {onApplyCutNow && (
            <Button
              size="sm"
              className="bg-red-600 hover:bg-red-700 text-white font-bold"
              onClick={() => onApplyCutNow(seg.id, editStartTime, editEndTime)}
              disabled={isApplyingCut || cutInProgress}
              title={cutInProgress ? "Another cut is in progress" : undefined}
              data-testid={`button-cut-now-${idx}`}
            >
              {isApplyingCut ? (
                <Loader2 className="w-3 h-3 mr-1 animate-spin" />
              ) : (
                <Scissors className="w-3 h-3 mr-1" />
              )}
              Cut Now
            </Button>
          )}
          {/* Mark for later */}
          <Button
            size="sm"
            variant="outline"
            onClick={() => onUpdate(seg.id, {
              resolutionStatus: "resolved",
              resolutionNote: `Cut segment ${editStartTime}-${editEndTime}`,
              startTime: editStartTime,
              endTime: editEndTime
            })}
            disabled={isUpdating}
            data-testid={`button-cut-segment-${idx}`}
          >
            Mark for Later
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onUpdate(seg.id, {
              resolutionStatus: "ignored",
              resolutionNote: "Reviewed and marked safe to publish"
            })}
            disabled={isUpdating}
            data-testid={`button-ignore-segment-${idx}`}
          >
            Ignore
          </Button>
        </div>
      )}
    </div>
  );
}

export default function VideoEditor() {
  const [, params] = useRoute("/videos/:id");
  const id = parseInt(params?.id || "0");
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { user, isLoading: authLoading } = useAuth();
  const processing = useProcessing();
  const cutProgress = useCutProgress();

  const { data: video, isLoading, refetch } = useVideo(id);
  
  // Block search role users from video pages
  const userRole = user?.role;
  const isSearchOnly = userRole === "search";
  
  // Poll status if active or if data is still loading (no transcript/title yet)
  const isProcessing = ["uploading", "transcribing", "generating_metadata", "publishing"].includes(video?.status || "");
  const needsDataRefresh = video && !video.transcript && video.status !== "failed";
  const isActive = isProcessing || needsDataRefresh;
  useVideoStatus(id, isActive);

  // Auto-refetch when processing or waiting for data
  useEffect(() => {
    if (isActive) {
      const interval = setInterval(() => refetch(), 3000); // Poll every 3s
      return () => clearInterval(interval);
    }
  }, [isActive, refetch]);

  // Mutations
  const updateMutation = useUpdateVideo();
  const generateMetaMutation = useGenerateMetadata();
  const generateThumbMutation = useGenerateThumbnail();
  const publishMutation = usePublishVideo();
  const analyzeContentMutation = useAnalyzeContentStart();
  const analyzeContentEndMutation = useAnalyzeContentEnd();
  const suggestClipsMutation = useSuggestClips();
  const createClipMutation = useCreateClip();
  const saveTrimMutation = useSaveTrimTimes();
  const applyTrimMutation = useApplyTrim();
  const applyCutMutation = useApplyCut();
  const undoMutation = useUndoOperation();
  const retranscribeMutation = useRetranscribe();
  const { data: operations } = useVideoOperations(id);
  const queryClient = useQueryClient();
  
  // Confidentiality check
  const { data: confidentialityCheck, refetch: refetchConfCheck } = useQuery<ConfidentialityCheck | null>({
    queryKey: ['/api/videos', id, 'confidentiality-check'],
    queryFn: async () => {
      const res = await fetch(`/api/videos/${id}/confidentiality-check`, { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
    enabled: !!id,
  });
  
  const runConfidentialityCheckMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/videos/${id}/confidentiality-check`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/videos', id, 'confidentiality-check'] });
      queryClient.invalidateQueries({ queryKey: ['/api/videos', id] });
      refetch();
      toast({ title: "Confidentiality check complete", description: "Review the results below." });
    },
    onError: (err: any) => {
      toast({ variant: "destructive", title: "Check failed", description: err.message || "Could not complete analysis." });
    }
  });

  // Update segment (times and/or resolution status)
  const updateSegmentMutation = useMutation({
    mutationFn: async ({ segmentId, resolutionStatus, resolutionNote, startTime, endTime }: {
      segmentId: string;
      resolutionStatus?: string;
      resolutionNote?: string;
      startTime?: string;
      endTime?: string;
    }) => {
      const res = await apiRequest("PATCH", `/api/videos/${id}/confidentiality-check/segments/${segmentId}`, {
        resolutionStatus,
        resolutionNote,
        startTime,
        endTime
      });
      return res.json();
    },
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ['/api/videos', id, 'confidentiality-check'] });
      queryClient.invalidateQueries({ queryKey: ['/api/videos', id] });
      refetch();
      // Different toast messages based on what was updated
      if (vars.resolutionStatus === "resolved") {
        toast({ title: "Segment marked for cut", description: "The segment will be cut from the video before publishing." });
      } else if (vars.resolutionStatus === "ignored") {
        toast({ title: "Segment ignored", description: "The segment has been marked safe to publish." });
      } else if (vars.resolutionStatus === "pending") {
        toast({ title: "Segment reset", description: "The segment is back to pending review." });
      } else if (vars.startTime || vars.endTime) {
        toast({ title: "Times saved", description: `Updated to ${vars.startTime || ''} → ${vars.endTime || ''}` });
      }
    },
    onError: (err: any) => {
      toast({ variant: "destructive", title: "Update failed", description: err.message || "Could not update segment." });
    }
  });

  // Check if user is admin/superadmin
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  
  // Trim state (local form state)
  const [trimStartTime, setTrimStartTime] = useState("00:00:00");
  const [trimEndTime, setTrimEndTime] = useState("");
  const [aiStartAnalysis, setAiStartAnalysis] = useState<{ reason: string; confidence: string } | null>(null);
  const [aiEndAnalysis, setAiEndAnalysis] = useState<{ suggestedEndMs: number | null; reason: string; confidence: string; shouldTrim: boolean } | null>(null);
  
  // Helper functions for time conversion
  const msToTimeString = (ms: number | null | undefined): string => {
    if (ms === null || ms === undefined) return "";
    const hours = Math.floor(ms / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  };
  
  const timeStringToMs = (time: string): number | null => {
    if (!time) return null;
    const match = time.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
    if (!match) return null;
    const hours = parseInt(match[1]);
    const minutes = parseInt(match[2]);
    const seconds = parseInt(match[3]);
    return hours * 3600000 + minutes * 60000 + seconds * 1000;
  };
  
  // Sync trim times from video data
  useEffect(() => {
    if (video) {
      setTrimStartTime(msToTimeString(video.trimStartMs) || "00:00:00");
      setTrimEndTime(msToTimeString(video.trimEndMs) || "");
    }
  }, [video?.trimStartMs, video?.trimEndMs]);
  
  // Fetch user's publish permissions and channels
  const { data: publishInfo, isLoading: publishInfoLoading } = usePublishInfo();
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [videoKey, setVideoKey] = useState(Date.now()); // For forcing video player reload after cuts
  
  // Auto-select first channel or default channel when loaded
  useEffect(() => {
    if (publishInfo && !selectedChannelId) {
      if (publishInfo.defaultChannel) {
        setSelectedChannelId(publishInfo.defaultChannel.id);
      } else if (publishInfo.channels.length > 0) {
        setSelectedChannelId(publishInfo.channels[0].id);
      }
    }
  }, [publishInfo, selectedChannelId]);

  // Local state for form
  const [formData, setFormData] = useState({
    title: "",
    description: "",
    tags: "",
    thumbnailPrompt: "",
    speakerImageUrl: "",
    privacyStatus: "private" as "public" | "private" | "unlisted",
  });

  // Sync local state when data loads
  useEffect(() => {
    if (video) {
      setFormData({
        title: video.title || "",
        description: video.description || "",
        tags: video.tags || "",
        thumbnailPrompt: video.thumbnailPrompt || "",
        speakerImageUrl: video.speakerImageUrl || "",
        privacyStatus: (video.privacyStatus as any) || "private",
      });
    }
  }, [video]);

  if (authLoading || isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }
  
  // Block search role users from video pages
  if (isSearchOnly) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center p-8 bg-white rounded-2xl border border-slate-200 shadow-sm max-w-md">
          <h2 className="text-2xl font-bold text-slate-900 mb-2">Access Denied</h2>
          <p className="text-slate-500 mb-4">Your account only has search access. Contact an admin for video editing permissions.</p>
          <Button onClick={() => setLocation("/")} data-testid="button-go-home">
            Go Home
          </Button>
        </div>
      </div>
    );
  }
  
  if (!video) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center p-8">
          <h2 className="text-xl font-bold text-slate-900 mb-2">Video not found</h2>
          <Button onClick={() => setLocation("/")} data-testid="button-go-home">
            Go Home
          </Button>
        </div>
      </div>
    );
  }

  const handleSave = () => {
    updateMutation.mutate({
      id,
      ...formData,
    }, {
      onSuccess: () => {
        toast({ title: "Changes saved", description: "Your video details have been updated." });
      }
    });
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-20">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button 
              onClick={() => setLocation("/")}
              className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-500"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="h-6 w-px bg-slate-200" />
            <h1 className="font-bold text-lg text-slate-900 truncate max-w-xs sm:max-w-md" title={video.originalFilename || undefined}>
              {video.originalFilename || "Untitled Video"}
            </h1>
            <StatusBadge status={video.status} />
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={handleSave}
              disabled={updateMutation.isPending}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors"
            >
              {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save Draft
            </button>

            <button
              onClick={() => {
                toast({ title: "Analyzing...", description: "AI is finding clip-worthy segments" });
                suggestClipsMutation.mutate(id, {
                  onSuccess: (data) => {
                    toast({ title: "Clips Found!", description: `Found ${data.clips.length} potential clips` });
                    refetch();
                  },
                  onError: () => toast({ variant: "destructive", title: "Failed", description: "Could not analyze video for clips" })
                });
              }}
              disabled={suggestClipsMutation.isPending || !video.transcript}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-violet-100 text-violet-700 hover:bg-violet-200 transition-colors disabled:opacity-50"
            >
              {suggestClipsMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Film className="w-4 h-4" />}
              Suggest Clips
            </button>

            {video.youtubeUrl ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={() => setLocation(`/videos/${id}/captions`)}
                  data-testid="button-captions"
                >
                  <Languages className="w-4 h-4 mr-2" />
                  Captions
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setLocation(`/videos/${id}/clips`)}
                  data-testid="button-clip-studio"
                >
                  <Scissors className="w-4 h-4 mr-2" />
                  Clip Studio
                </Button>
                <a
                  href={video.youtubeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-5 py-2 rounded-lg text-sm font-bold shadow-sm transition-all"
                  data-testid="link-youtube"
                >
                  <Youtube className="w-4 h-4" /> View on YouTube
                </a>
              </div>
            ) : (video.status === 'failed') ? (
              <div className="flex items-center gap-2">
                <div className="flex flex-col items-end gap-1">
                  <span className="text-sm text-red-600 font-medium">Publish failed</span>
                  {video.errorMessage && (
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(video.errorMessage || '');
                        toast({ title: "Copied", description: "Error message copied to clipboard" });
                      }}
                      className="text-xs text-slate-500 hover:text-slate-700 underline cursor-pointer max-w-xs truncate"
                      title={video.errorMessage}
                      data-testid="button-copy-error"
                    >
                      {video.errorMessage.length > 40 ? video.errorMessage.slice(0, 40) + '...' : video.errorMessage}
                    </button>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => updateMutation.mutate({ id, status: 'ready_to_edit' as any, errorMessage: null as any }, {
                    onSuccess: () => {
                      toast({ title: "Status reset", description: "You can try publishing again." });
                      refetch();
                    }
                  })}
                  disabled={updateMutation.isPending}
                  data-testid="button-reset-status"
                >
                  {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                  Reset
                </Button>
              </div>
            ) : (video.status === 'publishing') ? (
              <div className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
                <span className="text-sm text-amber-600 font-medium">Publishing...</span>
              </div>
            ) : publishInfo?.canPublish ? (
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={() => setLocation(`/videos/${id}/captions`)}
                  data-testid="button-captions-prepublish"
                >
                  <Languages className="w-4 h-4 mr-2" />
                  Captions
                </Button>
                {publishInfo.showChannelSelector && publishInfo.channels.length > 0 && (
                  <select
                    value={selectedChannelId}
                    onChange={(e) => setSelectedChannelId(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-slate-200 text-sm font-medium bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
                    data-testid="select-channel"
                    disabled={publishInfoLoading}
                  >
                    {publishInfo.channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>{ch.name}</option>
                    ))}
                  </select>
                )}
                {!publishInfo.showChannelSelector && publishInfo.defaultChannel && (
                  <span className="text-sm text-slate-500 px-2">
                    Publishing to: <strong>{publishInfo.defaultChannel.name}</strong>
                  </span>
                )}
                <button
                  onClick={() => {
                    processing.startProcessing('publish', video.title || 'Untitled Video');
                    publishMutation.mutate({ id, channelId: selectedChannelId || undefined }, {
                      onSuccess: () => {
                        processing.complete(true, "Video published to YouTube!");
                        toast({ title: "Publishing complete", description: "Your video is now on YouTube." });
                      },
                      onError: (err: any) => {
                        processing.complete(false, err.message || "Publish failed");
                        toast({ variant: "destructive", title: "Publish failed", description: err.message });
                      }
                    });
                  }}
                  disabled={video.status !== 'ready_to_edit' || publishMutation.isPending || !selectedChannelId}
                  title={!selectedChannelId ? "No channel assigned - ask superadmin" : undefined}
                  className="flex items-center gap-2 bg-primary hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed text-white px-5 py-2 rounded-lg text-sm font-bold shadow-md shadow-primary/20 transition-all"
                  data-testid="button-publish"
                >
                  {publishMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Youtube className="w-4 h-4" />}
                  Publish
                </button>
              </div>
            ) : (
              <span className="text-sm text-slate-400">No publish access</span>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 grid grid-cols-1 lg:grid-cols-3 gap-8">

        {/* Left Column - Main Edit Area */}
        <div className="lg:col-span-2 space-y-8">

          {/* Video Player Card */}
          <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
            <div className="aspect-video bg-slate-900 rounded-xl overflow-hidden">
              {video.storagePath ? (
                <video
                  key={videoKey}
                  className="w-full h-full"
                  controls
                  preload="metadata"
                  poster={video.thumbnailUrl || undefined}
                >
                  <source src={`/uploads/${video.storagePath.split('/').pop()}?v=${videoKey}`} type="video/mp4" />
                  Your browser does not support the video tag.
                </video>
              ) : (
                <div className="w-full h-full flex items-center justify-center text-slate-400">
                  <div className="text-center">
                    <Loader2 className="w-8 h-8 animate-spin mx-auto mb-2" />
                    <p className="text-sm">Loading video...</p>
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between mt-2">
              {video.originalFilename && (
                <p className="text-xs text-slate-500 truncate" title={video.originalFilename}>
                  File: {video.originalFilename}
                </p>
              )}
              <button
                onClick={() => setVideoKey(Date.now())}
                className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700 px-2 py-1 rounded hover:bg-slate-100"
                title="Reload video after cuts"
              >
                <RefreshCw className="w-3 h-3" />
                Refresh Video
              </button>
            </div>

            {/* Title with Options - Under Video Player */}
            <div className="mt-4">
              <label className="block text-sm font-semibold text-slate-700 mb-2">Title</label>
              <textarea
                value={formData.title}
                onChange={(e) => setFormData(p => ({ ...p, title: e.target.value }))}
                rows={2}
                className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-primary focus:ring-4 focus:ring-primary/10 outline-none transition-all font-medium text-lg resize-none"
                placeholder="Type a custom title..."
              />

              {/* AI-Generated Title + Thumbnail Paired Options */}
              {video?.thumbnailOptions && Array.isArray(video.thumbnailOptions) && video.thumbnailOptions.length > 0 && (
                <div className="mt-4 space-y-2">
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">AI-Generated Options (click to use title + thumbnail):</p>
                  {(video.thumbnailOptions as Array<{text: string, prompt: string, title?: string}>).map((option, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setFormData(p => ({
                        ...p,
                        title: option.title || option.text,
                        thumbnailPrompt: `${option.prompt}. TEXT OVERLAY: "${option.text}"${option.title ? `. SUBTITLE: "${option.title}"` : ""}`
                      }))}
                      className={cn(
                        "w-full text-left p-3 rounded-lg border transition-all",
                        formData.title === (option.title || option.text)
                          ? "border-primary bg-primary/5 ring-2 ring-primary/20"
                          : "border-slate-200 hover:border-primary/50 hover:bg-slate-50"
                      )}
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <span className="inline-block px-2 py-0.5 bg-slate-900 text-white text-xs font-bold rounded">
                          {option.text}
                        </span>
                        {formData.title === (option.title || option.text) && (
                          <span className="text-xs text-primary font-medium">✓ Selected</span>
                        )}
                      </div>
                      {option.title && (
                        <span className="block text-sm font-medium text-slate-700">→ {option.title}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Metadata Card */}
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold font-display text-slate-900">Video Details</h2>
              <button
                onClick={() => generateMetaMutation.mutate(id)}
                disabled={generateMetaMutation.isPending || video.status === 'uploading' || video.status === 'transcribing'}
                className="flex items-center gap-2 text-sm font-medium text-primary bg-primary/10 hover:bg-primary/20 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
              >
                {generateMetaMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                Regenerate AI Metadata
              </button>
            </div>

            <div className="space-y-5">

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">Description</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData(p => ({ ...p, description: e.target.value }))}
                  rows={6}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-primary focus:ring-4 focus:ring-primary/10 outline-none transition-all resize-none"
                  placeholder="What is your video about?"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">Tags</label>
                <input
                  value={formData.tags}
                  onChange={(e) => setFormData(p => ({ ...p, tags: e.target.value }))}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-primary focus:ring-4 focus:ring-primary/10 outline-none transition-all text-sm font-mono text-slate-600"
                  placeholder="tag1, tag2, tag3"
                />
              </div>
            </div>
          </section>

          {/* Clip Trimming Card */}
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <div className="flex items-center justify-between gap-4 mb-6 flex-wrap">
              <h2 className="text-xl font-bold font-display text-slate-900 flex items-center gap-2">
                <Scissors className="w-5 h-5" />
                Clip Trimming
              </h2>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => {
                    analyzeContentMutation.mutate(id, {
                      onSuccess: (result) => {
                        setTrimStartTime(msToTimeString(result.suggestedStartMs) || "00:00:00");
                        setAiStartAnalysis({ reason: result.reason, confidence: result.confidence });
                        toast({ title: "AI Analysis Complete", description: result.reason });
                      },
                      onError: () => {
                        toast({ variant: "destructive", title: "Analysis Failed", description: "Could not analyze transcript" });
                      }
                    });
                  }}
                  disabled={analyzeContentMutation.isPending || !video.transcript}
                  className="flex items-center gap-2 text-sm font-medium text-primary bg-primary/10 hover:bg-primary/20 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
                  data-testid="button-analyze-content-start"
                >
                  {analyzeContentMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  Find Start
                </button>
                <button
                  onClick={() => {
                    analyzeContentEndMutation.mutate(id, {
                      onSuccess: (result) => {
                        if (result.shouldTrim && result.suggestedEndMs) {
                          setTrimEndTime(msToTimeString(result.suggestedEndMs) || "");
                        }
                        setAiEndAnalysis(result);
                        toast({ 
                          title: result.shouldTrim ? "End Point Found" : "No Trim Needed", 
                          description: result.reason 
                        });
                      },
                      onError: () => {
                        toast({ variant: "destructive", title: "Analysis Failed", description: "Could not analyze transcript end" });
                      }
                    });
                  }}
                  disabled={analyzeContentEndMutation.isPending || !video.transcript}
                  className="flex items-center gap-2 text-sm font-medium text-amber-700 bg-amber-100 hover:bg-amber-200 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
                  data-testid="button-analyze-content-end"
                >
                  {analyzeContentEndMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  Find End
                </button>
              </div>
            </div>
            
            {/* AI Start Suggestion Display */}
            {(video.suggestedStartMs !== null && video.suggestedStartMs !== undefined) || aiStartAnalysis ? (
              <div className="bg-primary/5 border border-primary/20 rounded-xl p-4 mb-4">
                <div className="flex items-start gap-3">
                  <Sparkles className="w-5 h-5 text-primary mt-0.5" />
                  <div className="flex-1">
                    <p className="text-sm font-medium text-slate-900">
                      Suggested Start: <span className="font-mono text-primary">{msToTimeString(video.suggestedStartMs) || "00:00:00"}</span>
                    </p>
                    {aiStartAnalysis && (
                      <p className="text-xs text-slate-600 mt-1">{aiStartAnalysis.reason}</p>
                    )}
                    <button
                      onClick={() => setTrimStartTime(msToTimeString(video.suggestedStartMs) || "00:00:00")}
                      className="text-xs text-primary hover:underline mt-2"
                      data-testid="button-use-start-suggestion"
                    >
                      Use this start time
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
            
            {/* AI End Suggestion Display */}
            {aiEndAnalysis ? (
              <div className={`${aiEndAnalysis.shouldTrim ? 'bg-amber-50 border-amber-200' : 'bg-green-50 border-green-200'} border rounded-xl p-4 mb-4`}>
                <div className="flex items-start gap-3">
                  <Sparkles className={`w-5 h-5 mt-0.5 ${aiEndAnalysis.shouldTrim ? 'text-amber-600' : 'text-green-600'}`} />
                  <div className="flex-1">
                    {aiEndAnalysis.shouldTrim && aiEndAnalysis.suggestedEndMs ? (
                      <>
                        <p className="text-sm font-medium text-slate-900">
                          Suggested End: <span className="font-mono text-amber-700">{msToTimeString(aiEndAnalysis.suggestedEndMs)}</span>
                        </p>
                        <p className="text-xs text-slate-600 mt-1">{aiEndAnalysis.reason}</p>
                        <button
                          onClick={() => setTrimEndTime(msToTimeString(aiEndAnalysis.suggestedEndMs) || "")}
                          className="text-xs text-amber-700 hover:underline mt-2"
                          data-testid="button-use-end-suggestion"
                        >
                          Use this end time
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="text-sm font-medium text-green-700">No end trim needed</p>
                        <p className="text-xs text-slate-600 mt-1">{aiEndAnalysis.reason}</p>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ) : null}
            
            <div className="grid grid-cols-2 gap-4 mb-5">
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2 flex items-center gap-2">
                  <Clock className="w-4 h-4" />
                  Start Time
                </label>
                <input
                  value={trimStartTime}
                  onChange={(e) => setTrimStartTime(e.target.value)}
                  placeholder="00:00:00"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-primary focus:ring-4 focus:ring-primary/10 outline-none transition-all font-mono"
                  data-testid="input-trim-start"
                />
                <p className="text-xs text-slate-500 mt-1">Skip intros, small talk, tech setup</p>
              </div>
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2 flex items-center gap-2">
                  <Clock className="w-4 h-4" />
                  End Time
                </label>
                <input
                  value={trimEndTime}
                  onChange={(e) => setTrimEndTime(e.target.value)}
                  placeholder={video.durationMs ? msToTimeString(video.durationMs) : "Leave blank for full"}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-primary focus:ring-4 focus:ring-primary/10 outline-none transition-all font-mono"
                  data-testid="input-trim-end"
                />
                <p className="text-xs text-slate-500 mt-1">Cut sales pitches, closing chatter</p>
              </div>
            </div>
            
            {video.durationMs && (
              <p className="text-xs text-slate-500 mb-4">
                Video duration: <span className="font-mono">{msToTimeString(video.durationMs)}</span>
              </p>
            )}
            
            <div className="flex items-center gap-3 flex-wrap">
              <button
                onClick={() => {
                  const startMs = timeStringToMs(trimStartTime);
                  const endMs = trimEndTime ? timeStringToMs(trimEndTime) : null;

                  saveTrimMutation.mutate({ id, trimStartMs: startMs, trimEndMs: endMs }, {
                    onSuccess: () => {
                      toast({ title: "Trim Times Saved", description: "Video will be trimmed when published." });
                      refetch();
                    },
                    onError: (err: any) => {
                      toast({ variant: "destructive", title: "Save Failed", description: err.message });
                    }
                  });
                }}
                disabled={saveTrimMutation.isPending}
                className="flex items-center gap-2 bg-slate-200 hover:bg-slate-300 text-slate-700 px-4 py-2.5 rounded-xl text-sm font-medium transition-all disabled:opacity-50"
                data-testid="button-save-trim"
              >
                {saveTrimMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Save for Later
              </button>

              <button
                onClick={() => {
                  const startMs = timeStringToMs(trimStartTime);
                  const endMs = trimEndTime ? timeStringToMs(trimEndTime) : undefined;

                  if (!startMs && !endMs) {
                    toast({ variant: "destructive", title: "No trim set", description: "Set start or end time first" });
                    return;
                  }

                  // Use non-blocking progress toast for trims
                  cutProgress.start(video.title || 'Untitled Video');
                  applyTrimMutation.mutate({ id, trimStartMs: startMs || undefined, trimEndMs: endMs }, {
                    onSuccess: (result) => {
                      cutProgress.complete(true, "Trim complete! Re-transcribing...");
                      toast({ title: "Trim Complete", description: "Video updated successfully. Re-transcription started." });
                      setTrimStartTime("00:00:00");
                      setTrimEndTime("");
                      refetch();
                      setVideoKey(Date.now()); // Refresh video player
                    },
                    onError: (err: any) => {
                      cutProgress.fail(err.message || "Trim failed");
                      toast({ variant: "destructive", title: "Trim Failed", description: err.message });
                    }
                  });
                }}
                disabled={applyTrimMutation.isPending || cutProgress.isActive || ((!trimStartTime || trimStartTime === "00:00:00") && !trimEndTime)}
                title={cutProgress.isActive ? "Another cut is in progress" : undefined}
                className="flex items-center gap-2 bg-primary hover:bg-primary/90 text-white px-4 py-2.5 rounded-xl text-sm font-bold transition-all disabled:opacity-50 shadow-md"
                data-testid="button-apply-trim"
              >
                {applyTrimMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Scissors className="w-4 h-4" />}
                Apply Trim Now
              </button>

              {operations && operations.length > 0 && (
                <button
                  onClick={() => {
                    undoMutation.mutate(id, {
                      onSuccess: (result) => {
                        toast({ title: "Undo successful", description: result.message });
                        refetch();
                      },
                      onError: (err: any) => {
                        toast({ variant: "destructive", title: "Undo failed", description: err.message });
                      }
                    });
                  }}
                  disabled={undoMutation.isPending}
                  className="flex items-center gap-2 bg-amber-100 hover:bg-amber-200 text-amber-800 px-4 py-2.5 rounded-xl text-sm font-medium transition-all disabled:opacity-50"
                  data-testid="button-undo"
                >
                  {undoMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Undo2 className="w-4 h-4" />}
                  Undo (v{operations.length})
                </button>
              )}
            </div>

            {/* Operation History & Re-transcribe */}
            {operations && operations.length > 0 && (
              <div className="mt-4 p-4 bg-green-50 border border-green-200 rounded-xl">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-center gap-3">
                    <CheckCircle2 className="w-5 h-5 text-green-600" />
                    <div>
                      <p className="text-sm font-medium text-green-800">
                        Video edited (v{operations.length})
                      </p>
                      <p className="text-xs text-green-600">
                        {operations[operations.length - 1]?.description || 'Last operation completed'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        toast({ title: "Re-transcribing...", description: "This may take a few minutes" });
                        retranscribeMutation.mutate(id, {
                          onSuccess: () => {
                            toast({ title: "Transcription started", description: "Video is being re-transcribed. Refresh in a few minutes." });
                          },
                          onError: (err: any) => {
                            toast({ variant: "destructive", title: "Failed", description: err.message });
                          }
                        });
                      }}
                      disabled={retranscribeMutation.isPending || video.status === "transcribing"}
                      className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-all disabled:opacity-50"
                      data-testid="button-retranscribe"
                    >
                      {retranscribeMutation.isPending || video.status === "transcribing" ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <RefreshCw className="w-4 h-4" />
                      )}
                      {video.status === "transcribing" ? "Transcribing..." : "Re-transcribe"}
                    </button>
                    <button
                      onClick={() => {
                        // Show operation history modal or expand
                        const historyText = operations.map((op, i) =>
                          `v${op.version}: ${op.description} (${new Date(op.createdAt).toLocaleString()})`
                        ).join('\n');
                        toast({ title: "Edit History", description: historyText });
                      }}
                      className="flex items-center gap-2 bg-white border border-green-300 hover:bg-green-50 text-green-700 px-3 py-2 rounded-lg text-sm font-medium transition-all"
                      data-testid="button-view-history"
                    >
                      <History className="w-4 h-4" />
                      History
                    </button>
                  </div>
                </div>
                <p className="text-xs text-green-600 mt-2">
                  After trimming, re-transcribe to get accurate timestamps for the edited video.
                </p>
              </div>
            )}
          </section>

          {/* Transcript Card */}
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold font-display text-slate-900">Transcript</h2>
              <Button
                variant="outline"
                onClick={() => setLocation(`/videos/${id}/captions`)}
                className="flex items-center gap-2"
                data-testid="button-manage-captions"
              >
                <Languages className="w-4 h-4" />
                Manage Captions
              </Button>
            </div>
            <div className="bg-slate-50 rounded-xl p-4 h-64 overflow-y-auto border border-slate-100 text-sm leading-relaxed text-slate-600">
              <textarea
                value={video.transcript || ""}
                readOnly
                className="w-full h-full p-4 bg-slate-50 text-sm leading-relaxed text-slate-600 resize-none outline-none font-mono"
              />
            </div>
          </section>

          {/* Clip Suggestions */}
          {video?.clipSuggestions && Array.isArray(video.clipSuggestions) && video.clipSuggestions.length > 0 && (
            <section className="bg-gradient-to-br from-violet-50 to-purple-50 rounded-2xl border border-violet-200 p-6 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <Film className="w-5 h-5 text-violet-600" />
                <h2 className="text-xl font-bold font-display text-slate-900">Suggested Clips</h2>
                <Badge variant="secondary" className="bg-violet-100 text-violet-700">
                  {(video.clipSuggestions as ClipSuggestion[]).length} found
                </Badge>
              </div>
              <p className="text-sm text-slate-500 mb-4">
                These segments could work well as standalone short-form content. Click "Create Clip" to open as a new video.
              </p>
              <div className="space-y-3">
                {(video.clipSuggestions as ClipSuggestion[]).map((clip, idx) => (
                  <div
                    key={idx}
                    className="bg-white rounded-xl border border-violet-100 p-4 hover:border-violet-300 transition-all"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <h3 className="font-semibold text-slate-900 mb-1">{clip.title}</h3>
                        <p className="text-sm text-slate-500 mb-2">{clip.description}</p>
                        <div className="flex items-center gap-3 text-xs text-slate-400">
                          <span className="font-mono bg-slate-100 px-2 py-0.5 rounded">
                            {clip.startTime} → {clip.endTime}
                          </span>
                          <span>
                            {Math.round((clip.endMs - clip.startMs) / 60000)} min
                          </span>
                        </div>
                        {clip.hook && (
                          <p className="text-xs text-violet-600 mt-2 italic">
                            "{clip.hook}"
                          </p>
                        )}
                        {clip.topics && clip.topics.length > 0 && (
                          <div className="flex gap-1 mt-2 flex-wrap">
                            {clip.topics.map((topic, tidx) => (
                              <Badge key={tidx} variant="outline" className="text-xs">
                                {topic}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                      <Button
                        size="sm"
                        onClick={() => {
                          toast({ title: "Creating clip...", description: "Setting up your new video" });
                          createClipMutation.mutate({
                            parentId: id,
                            startMs: clip.startMs,
                            endMs: clip.endMs,
                            title: clip.title,
                            description: clip.description
                          }, {
                            onSuccess: (newVideo) => {
                              toast({ title: "Clip created!", description: "Opening in new editor" });
                              setLocation(`/videos/${newVideo.id}`);
                            },
                            onError: () => toast({ variant: "destructive", title: "Failed", description: "Could not create clip" })
                          });
                        }}
                        disabled={createClipMutation.isPending}
                        className="bg-violet-600 hover:bg-violet-700 text-white shrink-0"
                      >
                        {createClipMutation.isPending ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <>
                            <Play className="w-3 h-3 mr-1" />
                            Create Clip
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Right Column - Thumbnail & Settings */}
        <div className="space-y-8">
          
          {/* Thumbnail Card */}
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-xl font-bold font-display text-slate-900 mb-4">Thumbnail</h2>
            
            <div className="aspect-video rounded-xl bg-slate-100 overflow-hidden border border-slate-200 mb-4 relative group">
              {video.thumbnailUrl ? (
                <img src={video.thumbnailUrl} alt="Thumbnail" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-slate-400">
                  <ImageIcon className="w-8 h-8 mb-2 opacity-50" />
                  <span className="text-xs font-medium">No Image</span>
                </div>
              )}
              {/* Overlay loader */}
              {generateThumbMutation.isPending && (
                <div className="absolute inset-0 bg-white/80 backdrop-blur-sm flex items-center justify-center z-10">
                  <Loader2 className="w-8 h-8 animate-spin text-primary" />
                </div>
              )}
            </div>

            <div className="space-y-3">
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider">Image Prompt</label>
              <textarea
                value={formData.thumbnailPrompt}
                onChange={(e) => setFormData(p => ({ ...p, thumbnailPrompt: e.target.value }))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:border-primary outline-none min-h-[200px] resize-y font-mono"
                placeholder={`Hyper-realistic, close-up, dramatic lighting, 8k, vibrant colors, expressive facial expression, [describe scene here], business casual clothing, 16:9 aspect ratio, high contrast, thumbnail style.

SCENE OPTIONS: shocked expression, frustrated face pointing at whiteboard, confident smile with arms crossed, concerned look holding document, excited expression.

SPEAKER IMAGE: If uploaded, the speaker's background will be removed and they will be incorporated as a photorealistic avatar on the right side of the frame.

TEXT OVERLAY: "YOUR TEXT HERE"`}
              />
              {video?.speakerImageUrl && (
                <p className="text-xs text-amber-600 mt-1">
                  📸 Speaker image will be integrated into the generated thumbnail with background removed.
                </p>
              )}

              <div className="flex gap-2 flex-wrap">
                <button
                  onClick={() => {
                    if (!formData.thumbnailPrompt) {
                      toast({ variant: "destructive", title: "Missing prompt", description: "Please enter a thumbnail prompt first" });
                      return;
                    }
                    toast({ title: "Generating...", description: "Creating your thumbnail with AI" });
                    generateThumbMutation.mutate({ id, prompt: formData.thumbnailPrompt }, {
                      onSuccess: () => {
                        toast({ title: "Thumbnail generated!", description: "Your new thumbnail is ready" });
                        refetch();
                      },
                      onError: (err) => {
                        toast({ variant: "destructive", title: "Generation failed", description: err.message || "Could not generate thumbnail" });
                      }
                    });
                  }}
                  disabled={generateThumbMutation.isPending}
                  className="flex-1 flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-white py-2.5 rounded-xl text-sm font-medium transition-all disabled:opacity-50"
                  data-testid="button-generate-thumbnail"
                >
                  {generateThumbMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                  {generateThumbMutation.isPending ? "Generating..." : "Generate New"}
                </button>

                <div className="relative">
                  <input
                    type="file"
                    id="thumbnail-upload"
                    className="hidden"
                    accept="image/*"
                    data-testid="input-thumbnail-upload"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;

                      const uploadFormData = new FormData();
                      uploadFormData.append('file', file);

                      try {
                        const res = await fetch(`/api/videos/${id}/upload-thumbnail`, {
                          method: 'POST',
                          body: uploadFormData
                        });
                        if (res.ok) {
                          toast({ title: "Thumbnail uploaded", description: "Your custom thumbnail has been set." });
                          refetch();
                        }
                      } catch (err) {
                        toast({ variant: "destructive", title: "Upload failed", description: "Could not upload thumbnail." });
                      }
                    }}
                  />
                  <label
                    htmlFor="thumbnail-upload"
                    className="flex items-center justify-center gap-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 py-2.5 px-4 rounded-xl text-sm font-medium transition-all cursor-pointer"
                    data-testid="button-upload-thumbnail"
                  >
                    <ImageIcon className="w-4 h-4" />
                    Upload
                  </label>
                </div>

                <div className="relative">
                  <input
                    type="file"
                    id="speaker-upload"
                    className="hidden"
                    accept="image/*"
                    data-testid="input-speaker-upload"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;

                      // Save reference to current prompt before FormData shadowing
                      const currentPrompt = formData.thumbnailPrompt;

                      const uploadFormData = new FormData();
                      uploadFormData.append('file', file);

                      try {
                        const res = await fetch(`/api/videos/${id}/speaker-image`, {
                          method: 'POST',
                          body: uploadFormData
                        });
                        if (res.ok) {
                          toast({ title: "Image uploaded", description: "Speaker image added successfully." });
                          refetch();
                          // Automatically trigger thumbnail generation
                          generateThumbMutation.mutate({ id, prompt: currentPrompt });
                        }
                      } catch (err) {
                        toast({ variant: "destructive", title: "Upload failed", description: "Could not upload speaker image." });
                      }
                    }}
                  />
                  <label
                    htmlFor="speaker-upload"
                    className="flex items-center justify-center gap-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 py-2.5 px-4 rounded-xl text-sm font-medium transition-all cursor-pointer"
                    data-testid="button-add-speaker"
                  >
                    <ImageIcon className="w-4 h-4" />
                    Add Speaker
                  </label>
                </div>
              </div>

              {video.speakerImageUrl && (
                <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0 border border-slate-200">
                    <img src={video.speakerImageUrl} alt="Speaker" className="w-full h-full object-cover" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-slate-900 truncate">Speaker Image Added</p>
                    <p className="text-[10px] text-slate-500">AI will recreate this person in thumbnail style</p>
                  </div>
                  <button
                    onClick={() => updateMutation.mutate({ id, speakerImageUrl: null }, { onSuccess: () => refetch() })}
                    className="text-slate-400 hover:text-red-500 transition-colors p-1"
                    title="Remove speaker image"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Speaker image recommendation */}
              <p className="text-xs text-slate-400 mt-2">
                📸 <strong>Speaker image tip:</strong> Use 512×512 px minimum (1024×1024 ideal) for best AI recreation of the person's likeness.
              </p>
            </div>
          </section>

          {/* Confidentiality Check */}
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-3">
                <Shield className="w-5 h-5 text-slate-700" />
                <h2 className="text-xl font-bold font-display text-slate-900">Confidentiality Check</h2>
              </div>
              {video.confidentialityStatus === "clear" && (
                <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200">
                  <CheckCircle2 className="w-3 h-3 mr-1" /> Clear
                </Badge>
              )}
              {video.confidentialityStatus === "flagged" && (
                <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
                  <AlertTriangle className="w-3 h-3 mr-1" /> Review Needed
                </Badge>
              )}
              {video.confidentialityStatus === "checking" && (
                <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
                  <Loader2 className="w-3 h-3 mr-1 animate-spin" /> Checking...
                </Badge>
              )}
            </div>
            
            <p className="text-sm text-slate-500 mb-4">
              Uses AI to scan the transcript for proprietary information, financial details, personal/health data, or company secrets that shouldn&apos;t be published publicly.
            </p>

            <Button
              onClick={() => runConfidentialityCheckMutation.mutate()}
              disabled={runConfidentialityCheckMutation.isPending || !video.transcript || video.confidentialityStatus === "checking"}
              className="w-full"
              variant="outline"
              data-testid="button-confidentiality-check"
            >
              {runConfidentialityCheckMutation.isPending || video.confidentialityStatus === "checking" ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Analyzing Transcript...
                </>
              ) : (
                <>
                  <Shield className="w-4 h-4 mr-2" />
                  Check for Confidential Content
                </>
              )}
            </Button>
            
            {!video.transcript && (
              <p className="text-xs text-slate-400 mt-2 text-center">
                Video must be transcribed first
              </p>
            )}

            {/* Results display */}
            {confidentialityCheck && confidentialityCheck.status === "completed" && (
              <div className="mt-4 space-y-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                  <p className="text-sm font-medium text-slate-700">{confidentialityCheck.summary}</p>
                  {((confidentialityCheck.highCount ?? 0) > 0 || (confidentialityCheck.mediumCount ?? 0) > 0 || (confidentialityCheck.lowCount ?? 0) > 0) ? (
                    <div className="flex items-center gap-2 mt-2">
                      {(confidentialityCheck.highCount ?? 0) > 0 && (
                        <Badge variant="destructive" className="text-xs">
                          {confidentialityCheck.highCount} High
                        </Badge>
                      )}
                      {(confidentialityCheck.mediumCount ?? 0) > 0 && (
                        <Badge className="bg-amber-100 text-amber-800 text-xs">
                          {confidentialityCheck.mediumCount} Medium
                        </Badge>
                      )}
                      {(confidentialityCheck.lowCount ?? 0) > 0 && (
                        <Badge variant="secondary" className="text-xs">
                          {confidentialityCheck.lowCount} Low
                        </Badge>
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Flagged Segments */}
                {confidentialityCheck.segments && (confidentialityCheck.segments as any[]).length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-slate-800">Flagged Segments</h3>
                    <p className="text-xs text-slate-500 mb-2">
                      Review each segment. Adjust start/end times if needed and click "Save Times". Then choose to <strong>Cut</strong> (remove from video) or <strong>Ignore</strong> (keep in video). You can change your decision anytime before publishing.
                    </p>
                    {(confidentialityCheck.segments as any[]).map((seg: any, idx: number) => {
                      const isResolved = seg.resolutionStatus === "resolved";
                      const isIgnored = seg.resolutionStatus === "ignored";
                      const isPending = !seg.resolutionStatus || seg.resolutionStatus === "pending";

                      return (
                        <SegmentCard
                          key={seg.id || idx}
                          segment={seg}
                          idx={idx}
                          isResolved={isResolved}
                          isIgnored={isIgnored}
                          isPending={isPending}
                          onUpdate={(segmentId, data) => updateSegmentMutation.mutate({ segmentId, ...data })}
                          isUpdating={updateSegmentMutation.isPending}
                          onApplyCutNow={(segmentId, startTime, endTime) => {
                            // Use non-blocking progress toast for cuts
                            cutProgress.start(video.title || 'Untitled Video');
                            applyCutMutation.mutate({ id, startTime, endTime, segmentId }, {
                              onSuccess: (result) => {
                                cutProgress.complete(true, "Cut complete! Re-transcribing...");
                                toast({ title: "Cut Complete", description: "Segment removed. Re-transcription started." });
                                updateSegmentMutation.mutate({ segmentId, resolutionStatus: "resolved", resolutionNote: "Cut applied" });
                                refetch();
                                refetchConfCheck();
                                setVideoKey(Date.now()); // Refresh video player
                              },
                              onError: (err: any) => {
                                cutProgress.fail(err.message || "Cut failed");
                                toast({ variant: "destructive", title: "Cut Failed", description: err.message });
                              }
                            });
                          }}
                          isApplyingCut={applyCutMutation.isPending}
                          cutInProgress={cutProgress.isActive}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Publishing Settings */}
          <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-xl font-bold font-display text-slate-900 mb-4">Visibility</h2>
            
            <div className="space-y-3">
              {[
                { value: 'public', icon: Globe, label: 'Public', desc: 'Everyone can see this video' },
                { value: 'unlisted', icon: Lock, label: 'Unlisted', desc: 'Only people with the link' },
                { value: 'private', icon: EyeOff, label: 'Private', desc: 'Only you can see this' },
              ].map((option) => (
                <button
                  key={option.value}
                  onClick={() => setFormData(p => ({ ...p, privacyStatus: option.value as any }))}
                  className={cn(
                    "w-full flex items-start gap-3 p-3 rounded-xl border transition-all text-left",
                    formData.privacyStatus === option.value
                      ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                      : "border-slate-200 hover:border-slate-300 bg-white"
                  )}
                >
                  <div className={cn(
                    "mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0",
                    formData.privacyStatus === option.value ? "text-primary" : "text-slate-400"
                  )}>
                    {formData.privacyStatus === option.value ? <CheckCircle2 className="w-5 h-5" /> : <div className="w-4 h-4 rounded-full border border-slate-300" />}
                  </div>
                  <div>
                    <div className="flex items-center gap-2 font-medium text-slate-900">
                      <option.icon className="w-3.5 h-3.5 text-slate-500" />
                      {option.label}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">{option.desc}</p>
                  </div>
                </button>
              ))}
            </div>
          </section>

        </div>
      </div>
    </div>
  );
}
