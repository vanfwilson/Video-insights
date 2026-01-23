import { useState, useMemo } from "react";
import { useVideos } from "@/hooks/use-videos";
import { useAuth } from "@/hooks/use-auth";
import { Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Plus, Video as VideoIcon, Calendar, ArrowRight, Settings, Users, Download, Cloud, Search, Trash2, Scissors, Upload, FileText, Loader2, Play, AlertTriangle, CheckCircle, Clock } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { format } from "date-fns";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Video as VideoType } from "@shared/schema";

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: any }> = {
  uploading: { label: "Uploading", color: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200", icon: Upload },
  transcribing: { label: "Transcribing", color: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200", icon: Clock },
  ready_to_edit: { label: "Ready to Edit", color: "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200", icon: FileText },
  generating_metadata: { label: "Generating", color: "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200", icon: Loader2 },
  publishing: { label: "Publishing", color: "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200", icon: Loader2 },
  published: { label: "Published", color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200", icon: CheckCircle },
  failed: { label: "Failed", color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200", icon: AlertTriangle },
};

export default function VideoList() {
  const { data: videos, isLoading } = useVideos();
  const { user, isLoading: authLoading } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const isSuperadmin = user?.role === "superadmin";
  const isAdmin = user?.role === "superadmin" || user?.role === "admin";
  const isSearchOnly = user?.role === "search";

  // Tab state - default to "processing" for admins, "my-videos" for others
  const [mainTab, setMainTab] = useState(isAdmin ? "processing" : "my-videos");
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Fetch all videos for admin view
  const { data: allVideos = [], isLoading: allVideosLoading } = useQuery<VideoType[]>({
    queryKey: ["/api/admin/all-videos"],
    enabled: isAdmin,
  });

  const deleteVideoMutation = useMutation({
    mutationFn: async (videoId: number) => {
      return apiRequest("DELETE", `/api/videos/${videoId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/all-videos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/videos"] });
      toast({ title: "Video deleted" });
    },
    onError: () => {
      toast({ title: "Failed to delete video", variant: "destructive" });
    },
  });

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: allVideos.length,
      uploading: 0,
      transcribing: 0,
      ready_to_edit: 0,
      generating_metadata: 0,
      published: 0,
      failed: 0,
    };
    allVideos.forEach(v => {
      const status = v.status || "ready_to_edit";
      if (counts[status] !== undefined) counts[status]++;
    });
    return counts;
  }, [allVideos]);

  const filteredAllVideos = useMemo(() => {
    let filtered = allVideos;

    if (statusFilter !== "all") {
      filtered = filtered.filter(v => v.status === statusFilter);
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(v =>
        v.title?.toLowerCase().includes(q) ||
        v.originalFilename?.toLowerCase().includes(q) ||
        v.description?.toLowerCase().includes(q)
      );
    }

    return filtered;
  }, [allVideos, statusFilter, searchQuery]);

  if (authLoading || isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-16 h-16 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
          <p className="text-muted-foreground font-medium animate-pulse">Loading your library...</p>
        </div>
      </div>
    );
  }

  // Block search role users - they only have search access
  if (isSearchOnly) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center p-8 bg-white rounded-2xl border border-slate-200 shadow-sm max-w-md">
          <h2 className="text-2xl font-bold text-slate-900 mb-2">Search Access Only</h2>
          <p className="text-slate-500 mb-4">Your account only has search access. Contact an admin for video permissions.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-20">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center text-primary">
              <VideoIcon className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900 font-display">Video Studio</h1>
          </div>
          <div className="flex items-center gap-3">
            {isSuperadmin && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-xl"
                    data-testid="button-settings-menu"
                  >
                    <Settings className="w-5 h-5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => setLocation("/admin")}
                    data-testid="menu-item-users"
                  >
                    <Users className="w-4 h-4 mr-2" />
                    Users
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      window.open('/api/admin/export-csv', '_blank');
                    }}
                    data-testid="menu-item-export-csv"
                  >
                    <Download className="w-4 h-4 mr-2" />
                    Export Data (CSV)
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="rounded-xl"
              onClick={() => setLocation("/cloud-storage")}
              data-testid="button-cloud-storage"
            >
              <Cloud className="w-5 h-5" />
            </Button>
            <Link href="/upload">
              <button className="flex items-center gap-2 bg-primary hover:bg-primary/90 text-white px-5 py-2.5 rounded-xl font-medium shadow-lg shadow-primary/25 hover:shadow-xl hover:shadow-primary/30 transition-all active:scale-95">
                <Plus className="w-5 h-5" />
                <span>New Upload</span>
              </button>
            </Link>
          </div>
        </div>
      </header>

      {/* Content with Tabs */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <Tabs value={mainTab} onValueChange={setMainTab} className="space-y-6">
          <TabsList className="grid w-full max-w-md grid-cols-2">
            <TabsTrigger value="processing" data-testid="tab-processing">
              <Clock className="w-4 h-4 mr-2" />
              Video Processing
            </TabsTrigger>
            <TabsTrigger value="my-videos" data-testid="tab-my-videos">
              <VideoIcon className="w-4 h-4 mr-2" />
              My Videos
            </TabsTrigger>
          </TabsList>

          {/* Processing Tab Content */}
          <TabsContent value="processing" className="space-y-6">
            {!isAdmin ? (
              <Card>
                <CardContent className="p-8 text-center">
                  <AlertTriangle className="w-12 h-12 text-yellow-600 mx-auto mb-4" />
                  <h2 className="text-xl font-bold text-slate-900 mb-2">Admin Access Required</h2>
                  <p className="text-slate-500">You need admin privileges to view the processing dashboard.</p>
                </CardContent>
              </Card>
            ) : (
              <>
                {/* Status Cards */}
                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-4">
                  {[
                    { key: "all", label: "All Videos" },
                    { key: "uploading", label: "Uploading" },
                    { key: "transcribing", label: "Transcribing" },
                    { key: "ready_to_edit", label: "Ready to Edit" },
                    { key: "generating_metadata", label: "Generating" },
                    { key: "published", label: "Published" },
                    { key: "failed", label: "Failed" },
                  ].map(({ key, label }) => {
                    const config = STATUS_CONFIG[key] || { label, color: "bg-slate-100 text-slate-800", icon: VideoIcon };
                    const Icon = config.icon;
                    return (
                      <Card
                        key={key}
                        className={`cursor-pointer hover:shadow-lg transition-all ${statusFilter === key ? "ring-2 ring-primary" : ""}`}
                        onClick={() => setStatusFilter(key)}
                        data-testid={`card-status-${key}`}
                      >
                        <CardContent className="p-4 text-center">
                          <div className="text-3xl font-bold text-slate-900">{statusCounts[key] || 0}</div>
                          <div className="text-xs text-muted-foreground mt-1 flex items-center justify-center gap-1">
                            {key !== "all" && <Icon className="w-3 h-3" />}
                            {label}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>

                {/* Search */}
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    placeholder="Search videos by title, filename, or description..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-10"
                    data-testid="input-search-videos"
                  />
                </div>

                {/* Video Grid */}
                {allVideosLoading ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
                  </div>
                ) : filteredAllVideos.length === 0 ? (
                  <Card>
                    <CardContent className="p-12 text-center">
                      <VideoIcon className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
                      <h3 className="text-lg font-semibold mb-2">No videos found</h3>
                      <p className="text-muted-foreground">
                        {searchQuery ? "Try adjusting your search query" : "No videos in this category yet"}
                      </p>
                    </CardContent>
                  </Card>
                ) : (
                  <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredAllVideos.map((video) => {
                      const statusConfig = STATUS_CONFIG[video.status || "ready_to_edit"] || STATUS_CONFIG.ready_to_edit;
                      const StatusIcon = statusConfig.icon;
                      const isClip = !!video.parentVideoId;
                      return (
                        <Card key={video.id} className="hover:shadow-lg transition-shadow" data-testid={`card-video-${video.id}`}>
                          <CardContent className="p-4 space-y-3">
                            <div className="aspect-video bg-slate-900 rounded-lg overflow-hidden relative">
                              {video.thumbnailUrl ? (
                                <img
                                  src={video.thumbnailUrl}
                                  alt={video.title || "Video thumbnail"}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center">
                                  <VideoIcon className="w-8 h-8 text-slate-400" />
                                </div>
                              )}
                              {video.youtubeId && (
                                <a
                                  href={`https://youtube.com/watch?v=${video.youtubeId}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="absolute bottom-2 right-2 bg-red-600 text-white p-1.5 rounded-lg"
                                >
                                  <Play className="w-4 h-4" />
                                </a>
                              )}
                              {isClip && (
                                <div className="absolute top-2 left-2">
                                  <Badge variant="secondary" className="flex items-center gap-1">
                                    <Scissors className="w-3 h-3" />
                                    Clip
                                  </Badge>
                                </div>
                              )}
                            </div>

                            <div>
                              <h3 className="font-semibold line-clamp-1">
                                {video.title || video.originalFilename || "Untitled"}
                              </h3>
                              <p className="text-sm text-muted-foreground line-clamp-2 mt-1">
                                {video.description || "No description"}
                              </p>
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <Badge className={statusConfig.color}>
                                <StatusIcon className="w-3 h-3 mr-1" />
                                {statusConfig.label}
                              </Badge>
                              <div className="flex gap-1">
                                <Link href={`/videos/${video.id}`}>
                                  <Button size="sm" variant="outline" data-testid={`button-edit-${video.id}`}>
                                    Edit
                                  </Button>
                                </Link>
                                {video.status === "published" && video.youtubeId && (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Link href={`/videos/${video.id}/clips`}>
                                        <Button size="sm" variant="outline" data-testid={`button-clips-${video.id}`}>
                                          <Scissors className="w-3 h-3 mr-1" />
                                          Clips
                                        </Button>
                                      </Link>
                                    </TooltipTrigger>
                                    <TooltipContent>Create clips from this video</TooltipContent>
                                  </Tooltip>
                                )}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => deleteVideoMutation.mutate(video.id)}
                                  disabled={deleteVideoMutation.isPending}
                                  data-testid={`button-delete-${video.id}`}
                                >
                                  <Trash2 className="w-4 h-4 text-red-500" />
                                </Button>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </TabsContent>

          {/* My Videos Tab Content */}
          <TabsContent value="my-videos">
            {!videos || videos.length === 0 ? (
              <div className="text-center py-24 bg-white rounded-3xl border border-slate-200 shadow-sm">
                <div className="w-20 h-20 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-6 text-slate-300">
                  <VideoIcon className="w-10 h-10" />
                </div>
                <h3 className="text-2xl font-bold text-slate-900 mb-2 font-display">No videos yet</h3>
                <p className="text-muted-foreground max-w-sm mx-auto mb-8">
                  Upload a video to get started with AI-powered transcription and publishing.
                </p>
                <Link href="/upload">
                  <button className="bg-primary hover:bg-primary/90 text-white px-8 py-3 rounded-xl font-medium shadow-lg shadow-primary/25 hover:-translate-y-0.5 transition-all">
                    Upload Your First Video
                  </button>
                </Link>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {videos.map((video, idx) => (
                  <motion.div
                    key={video.id}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: idx * 0.05 }}
                  >
                    <Link href={`/videos/${video.id}`} className="block group h-full">
                      <div className="bg-white h-full rounded-2xl border border-slate-200 overflow-hidden shadow-sm hover:shadow-xl hover:border-primary/30 transition-all duration-300 group-hover:-translate-y-1">
                        {/* Thumbnail Area */}
                        <div className="aspect-video bg-slate-100 relative overflow-hidden">
                          {video.thumbnailUrl ? (
                            <img
                              src={video.thumbnailUrl}
                              alt={video.title || "Thumbnail"}
                              className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 bg-slate-50">
                              <VideoIcon className="w-12 h-12 mb-2 opacity-50" />
                              <span className="text-sm font-medium">No Thumbnail</span>
                            </div>
                          )}
                          <div className="absolute top-3 right-3">
                            <StatusBadge status={video.status} className="bg-white/90 backdrop-blur-sm shadow-sm" />
                          </div>
                        </div>

                        {/* Content Area */}
                        <div className="p-5 flex flex-col gap-3">
                          <div className="flex-1">
                            <h3 className="font-bold text-lg text-slate-900 group-hover:text-primary transition-colors line-clamp-1 mb-1">
                              {video.title || video.originalFilename}
                            </h3>
                            <p className="text-sm text-slate-500 line-clamp-2 min-h-[2.5em]">
                              {video.description || "No description generated yet."}
                            </p>
                          </div>

                          <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-400">
                            <div className="flex items-center gap-1.5">
                              <Calendar className="w-3.5 h-3.5" />
                              {video.createdAt ? format(new Date(video.createdAt), 'MMM d, yyyy') : 'Unknown'}
                            </div>
                            <div className="flex items-center gap-1 text-primary font-medium opacity-0 group-hover:opacity-100 transition-opacity -translate-x-2 group-hover:translate-x-0 duration-300">
                              Edit Video <ArrowRight className="w-3.5 h-3.5" />
                            </div>
                          </div>
                        </div>
                      </div>
                    </Link>
                  </motion.div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
