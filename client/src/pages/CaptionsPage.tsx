import { useEffect, useState } from "react";
import { useRoute, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Loader2, ArrowLeft, Languages, Save, Trash2, Sparkles, Check
} from "lucide-react";
import { cn } from "@/lib/utils";
import { type VideoCaption, type Video, SUPPORTED_LANGUAGES } from "@shared/schema";

// Use shared language list
const LANGUAGES = SUPPORTED_LANGUAGES;

export default function CaptionsPage() {
  const [, params] = useRoute("/videos/:id/captions");
  const id = parseInt(params?.id || "0");
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // State
  const [sourceLanguage, setSourceLanguage] = useState("en-US");
  const [targetLanguages, setTargetLanguages] = useState<string[]>([]);
  const [editedCaptions, setEditedCaptions] = useState<Record<string, string>>({});

  // Fetch video
  const { data: video, isLoading: videoLoading } = useQuery<Video>({
    queryKey: ["/api/videos", id],
    queryFn: async () => {
      const res = await fetch(`/api/videos/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch video");
      return res.json();
    },
    enabled: !!id,
  });

  // Fetch captions
  const { data: captions = [], isLoading: captionsLoading } = useQuery<VideoCaption[]>({
    queryKey: ["/api/videos", id, "captions"],
    queryFn: async () => {
      const res = await fetch(`/api/videos/${id}/captions`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch captions");
      return res.json();
    },
    enabled: !!id,
  });

  // Initialize edited captions and auto-detect source language from existing captions
  useEffect(() => {
    if (captions.length > 0) {
      const initial: Record<string, string> = {};
      captions.forEach((cap) => {
        initial[cap.language] = cap.content;
      });
      setEditedCaptions(initial);

      // Auto-detect source language: prefer original caption, then any English variant, then first caption
      const originalCaption = captions.find(c => c.isOriginal);
      const englishCaption = captions.find(c => c.language.startsWith("en"));
      const detectedSource = originalCaption?.language || englishCaption?.language || captions[0]?.language || "en";
      setSourceLanguage(detectedSource);
    }
  }, [captions]);

  // Initialize source from video transcript if no captions exist
  useEffect(() => {
    if (video?.transcript && captions.length === 0 && !editedCaptions["en"]) {
      setEditedCaptions((prev) => ({
        ...prev,
        "en": video.transcript || "",
      }));
    }
  }, [video?.transcript, captions.length]);

  // Save caption mutation
  const saveMutation = useMutation({
    mutationFn: async ({ language, content }: { language: string; content: string }) => {
      const langName = LANGUAGES[language] || language;
      const res = await fetch(`/api/videos/${id}/captions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          language,
          languageName: langName,
          content,
          isOriginal: language === sourceLanguage,
        }),
      });
      if (!res.ok) throw new Error("Failed to save caption");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/videos", id, "captions"] });
      toast({ title: "Caption saved" });
    },
    onError: (err: any) => {
      toast({ variant: "destructive", title: "Save failed", description: err.message });
    },
  });

  // Delete caption mutation
  const deleteMutation = useMutation({
    mutationFn: async (language: string) => {
      const res = await fetch(`/api/videos/${id}/captions/${language}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete caption");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/videos", id, "captions"] });
      toast({ title: "Caption deleted" });
    },
    onError: (err: any) => {
      toast({ variant: "destructive", title: "Delete failed", description: err.message });
    },
  });

  // Translation queue state
  const [translationQueue, setTranslationQueue] = useState<string[]>([]);
  const [currentlyTranslating, setCurrentlyTranslating] = useState<string | null>(null);
  const [translationProgress, setTranslationProgress] = useState<{ completed: number; total: number }>({ completed: 0, total: 0 });

  // Translate a single language
  const translateSingleLanguage = async (targetLang: string): Promise<{ success: boolean; content?: string; error?: string }> => {
    try {
      const res = await fetch(`/api/videos/captions/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          videoId: id,
          sourceLanguage,
          targetLanguages: [targetLang], // Only translate ONE language
        }),
      });
      if (!res.ok) throw new Error("Translation failed");
      const data = await res.json();

      if (data.errors && data.errors[targetLang]) {
        return { success: false, error: data.errors[targetLang] };
      }

      return { success: true, content: data.translations?.[targetLang] };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  };

  // Process translation queue one at a time
  const handleTranslate = async () => {
    if (targetLanguages.length === 0) {
      toast({ variant: "destructive", title: "Select target languages", description: "Choose at least one language to translate to" });
      return;
    }

    // Make sure source caption is saved first
    if (editedCaptions[sourceLanguage]) {
      await saveMutation.mutateAsync({ language: sourceLanguage, content: editedCaptions[sourceLanguage] });
    }

    // Set up the queue
    const queue = [...targetLanguages];
    setTranslationQueue(queue);
    setTranslationProgress({ completed: 0, total: queue.length });

    let successCount = 0;
    let errorCount = 0;

    // Process one language at a time
    for (let i = 0; i < queue.length; i++) {
      const targetLang = queue[i];
      setCurrentlyTranslating(targetLang);
      setTranslationProgress({ completed: i, total: queue.length });

      const result = await translateSingleLanguage(targetLang);

      if (result.success && result.content) {
        successCount++;
        // Update the local state immediately so the text box appears
        setEditedCaptions(prev => ({ ...prev, [targetLang]: result.content! }));
        // Refresh captions list to show new entry
        queryClient.invalidateQueries({ queryKey: ["/api/videos", id, "captions"] });
      } else {
        errorCount++;
        toast({
          variant: "destructive",
          title: `Failed: ${LANGUAGES[targetLang] || targetLang}`,
          description: result.error || "Translation failed",
        });
      }
    }

    // Done with all translations
    setCurrentlyTranslating(null);
    setTranslationQueue([]);
    setTranslationProgress({ completed: queue.length, total: queue.length });

    if (errorCount > 0) {
      toast({
        variant: "destructive",
        title: "Some translations failed",
        description: `${successCount} succeeded, ${errorCount} failed`,
      });
    } else {
      toast({ title: "Translations complete", description: `${successCount} language${successCount !== 1 ? 's' : ''} translated` });
    }
  };

  const isTranslating = currentlyTranslating !== null;

  if (videoLoading || captionsLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }

  if (!video) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center p-8">
          <h2 className="text-xl font-bold text-slate-900 mb-2">Video not found</h2>
          <Button onClick={() => setLocation("/")}>Go Home</Button>
        </div>
      </div>
    );
  }

  // Languages that have captions
  const captionLanguages = captions.map((c) => c.language);

  return (
    <div className="min-h-screen bg-slate-50 pb-20">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setLocation(`/videos/${id}`)}
              className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-500"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="h-6 w-px bg-slate-200" />
            <div>
              <h1 className="font-bold text-lg text-slate-900">Caption Management</h1>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Video Preview Card */}
        <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <div className="flex gap-6">
            {/* Video thumbnail/preview */}
            <div className="w-64 shrink-0">
              <div className="aspect-video bg-slate-900 rounded-xl overflow-hidden">
                {video.thumbnailUrl ? (
                  <img
                    src={video.thumbnailUrl}
                    alt={video.title || "Video thumbnail"}
                    className="w-full h-full object-cover"
                  />
                ) : video.storagePath ? (
                  <video
                    className="w-full h-full object-cover"
                    poster={video.thumbnailUrl || undefined}
                    muted
                  >
                    <source src={`/uploads/${video.storagePath.split('/').pop()}`} type="video/mp4" />
                  </video>
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-slate-500">
                    <Languages className="w-8 h-8" />
                  </div>
                )}
              </div>
            </div>

            {/* Video info */}
            <div className="flex-1 min-w-0">
              <h2 className="text-2xl font-bold text-slate-900 mb-2 truncate">
                {video.title || video.originalFilename || "Untitled Video"}
              </h2>
              <p className="text-sm text-slate-500 mb-3">{video.originalFilename}</p>
              {video.description && (
                <p className="text-sm text-slate-600 line-clamp-3">{video.description}</p>
              )}
              <div className="mt-4 flex items-center gap-4">
                <Badge variant="outline">
                  {captions.length} caption{captions.length !== 1 ? "s" : ""}
                </Badge>
                {video.youtubeUrl && (
                  <a
                    href={video.youtubeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm text-primary hover:underline"
                  >
                    View on YouTube
                  </a>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Translation Panel */}
        <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center gap-3 mb-6">
            <Languages className="w-5 h-5 text-primary" />
            <h2 className="text-xl font-bold font-display text-slate-900">AI Translation</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Source Language */}
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-2">Source Language</label>
              <select
                value={sourceLanguage}
                onChange={(e) => setSourceLanguage(e.target.value)}
                className="w-full px-4 py-2 rounded-lg border border-slate-200 focus:border-primary outline-none"
              >
                {Object.entries(LANGUAGES).map(([code, name]) => (
                  <option key={code} value={code}>{name}</option>
                ))}
              </select>
              <p className="text-xs text-slate-500 mt-1">
                {captionLanguages.includes(sourceLanguage)
                  ? "Caption exists for this language"
                  : video?.transcript
                    ? "Will use video transcript"
                    : "No source content available"}
              </p>
            </div>

          </div>

          {/* Target Languages - Clickable Grid */}
          <div className="mt-6">
            <div className="flex items-center justify-between mb-3">
              <label className="text-sm font-semibold text-slate-700">
                Target Languages ({targetLanguages.length} selected)
              </label>
              <div className="flex gap-2">
                <button
                  onClick={() => setTargetLanguages([])}
                  className="text-xs text-slate-500 hover:text-slate-700"
                >
                  Clear all
                </button>
                <button
                  onClick={() => {
                    const allCodes = Object.keys(LANGUAGES).filter((c) => c !== sourceLanguage);
                    setTargetLanguages(allCodes);
                  }}
                  className="text-xs text-primary hover:text-primary/80"
                >
                  Select all
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {Object.entries(LANGUAGES).map(([code, name]) => {
                const isSelected = targetLanguages.includes(code);
                const isSource = code === sourceLanguage;
                const hasCaption = captionLanguages.includes(code);

                return (
                  <button
                    key={code}
                    onClick={() => {
                      if (isSource) return;
                      if (isSelected) {
                        setTargetLanguages(targetLanguages.filter((c) => c !== code));
                      } else {
                        setTargetLanguages([...targetLanguages, code]);
                      }
                    }}
                    disabled={isSource}
                    className={cn(
                      "px-3 py-1.5 rounded-full text-sm font-medium transition-all border",
                      isSource && "opacity-40 cursor-not-allowed bg-slate-100 border-slate-200 text-slate-500",
                      !isSource && isSelected && "bg-primary text-white border-primary",
                      !isSource && !isSelected && "bg-white border-slate-200 text-slate-700 hover:border-primary hover:text-primary"
                    )}
                  >
                    {hasCaption && <Check className="w-3 h-3 inline mr-1" />}
                    {name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Progress Bar - Shows during translation */}
          {isTranslating && (
            <div className="mt-6 p-4 bg-slate-50 rounded-xl border border-slate-200">
              <div className="flex items-center gap-3 mb-3">
                <Loader2 className="w-5 h-5 animate-spin text-primary" />
                <span className="font-medium text-slate-900">
                  Translating to {LANGUAGES[currentlyTranslating!] || currentlyTranslating}...
                </span>
                <span className="text-sm text-slate-500 ml-auto">
                  {translationProgress.completed + 1} of {translationProgress.total}
                </span>
              </div>

              {/* Progress bar */}
              <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-primary transition-all duration-500 ease-out rounded-full"
                  style={{ width: `${((translationProgress.completed + 0.5) / translationProgress.total) * 100}%` }}
                />
              </div>

              {/* Queue list */}
              <div className="mt-3 flex flex-wrap gap-2">
                {translationQueue.map((lang, idx) => {
                  const isComplete = idx < translationProgress.completed;
                  const isCurrent = lang === currentlyTranslating;
                  return (
                    <span
                      key={lang}
                      className={cn(
                        "px-2 py-1 rounded text-xs font-medium transition-all",
                        isComplete && "bg-green-100 text-green-700",
                        isCurrent && "bg-primary/20 text-primary animate-pulse",
                        !isComplete && !isCurrent && "bg-slate-100 text-slate-500"
                      )}
                    >
                      {isComplete && <Check className="w-3 h-3 inline mr-1" />}
                      {isCurrent && <Loader2 className="w-3 h-3 inline mr-1 animate-spin" />}
                      {LANGUAGES[lang] || lang}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Translate Button */}
          <div className="mt-6 flex justify-end">
            <Button
              onClick={handleTranslate}
              disabled={isTranslating || targetLanguages.length === 0}
              className="bg-primary hover:bg-primary/90"
            >
              {isTranslating ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Translating {translationProgress.completed + 1}/{translationProgress.total}...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 mr-2" />
                  Translate to {targetLanguages.length} Language{targetLanguages.length !== 1 ? "s" : ""}
                </>
              )}
            </Button>
          </div>
        </section>

        {/* Caption Editor */}
        <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <h2 className="text-xl font-bold font-display text-slate-900 mb-6">Caption Content</h2>

          <div className="space-y-6">
            {/* Source caption */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-semibold text-slate-700">
                  {LANGUAGES[sourceLanguage] || sourceLanguage} (Source)
                </label>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (editedCaptions[sourceLanguage]) {
                        saveMutation.mutate({ language: sourceLanguage, content: editedCaptions[sourceLanguage] });
                      }
                    }}
                    disabled={saveMutation.isPending}
                  >
                    <Save className="w-4 h-4 mr-1" />
                    Save
                  </Button>
                </div>
              </div>
              <textarea
                value={editedCaptions[sourceLanguage] || ""}
                onChange={(e) => setEditedCaptions((prev) => ({ ...prev, [sourceLanguage]: e.target.value }))}
                rows={10}
                className="w-full px-4 py-3 rounded-lg border border-slate-200 focus:border-primary outline-none font-mono text-sm resize-y"
                placeholder="Enter or paste SRT captions..."
              />
            </div>

            {/* Translated captions */}
            {captions
              .filter((c) => c.language !== sourceLanguage)
              .map((caption) => (
                <div key={caption.language}>
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <label className="text-sm font-semibold text-slate-700">
                        {caption.languageName || LANGUAGES[caption.language] || caption.language}
                      </label>
                      {caption.isAutoTranslated && (
                        <Badge variant="secondary" className="text-xs">AI Translated</Badge>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (editedCaptions[caption.language]) {
                            saveMutation.mutate({ language: caption.language, content: editedCaptions[caption.language] });
                          }
                        }}
                        disabled={saveMutation.isPending}
                      >
                        <Save className="w-4 h-4 mr-1" />
                        Save
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => deleteMutation.mutate(caption.language)}
                        disabled={deleteMutation.isPending}
                        className="text-red-600 hover:text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                  <textarea
                    value={editedCaptions[caption.language] || caption.content}
                    onChange={(e) => setEditedCaptions((prev) => ({ ...prev, [caption.language]: e.target.value }))}
                    rows={8}
                    className="w-full px-4 py-3 rounded-lg border border-slate-200 focus:border-primary outline-none font-mono text-sm resize-y"
                  />
                </div>
              ))}
          </div>
        </section>
      </div>
    </div>
  );
}
