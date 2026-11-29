import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  Video as VideoIcon,
  Plus,
  FolderOpen,
  Upload,
  CheckCircle2,
  Send,
  Scissors,
  Loader2,
  RefreshCw,
  Calendar,
  ArrowRight,
  FileVideo,
  Clock,
  Hash,
  Tag,
  Filter,
  Search,
  X,
  Check,
  ChevronRight,
  Home,
  Folder,
  File,
  FileText,
  FileImage,
  FileAudio
} from "lucide-react";
import { format } from "date-fns";
import { motion } from "framer-motion";
import type { Video, VideoCategory, ProcessingStage } from "@shared/schema";

interface InventoryStats {
  in_queue: number;
  uploaded: number;
  ready_to_publish: number;
  published: number;
  ready_for_clips: number;
  total: number;
}

interface DropboxFile {
  id: string;
  name: string;
  path: string;
  type: 'file' | 'folder' | 'deleted';
  size?: number;
  modified?: string;
}

// Video file extensions
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v', 'flv', 'wmv'];

function getFileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(ext || '')) {
    return <FileImage className="w-5 h-5 text-purple-400" />;
  }
  if (VIDEO_EXTENSIONS.includes(ext || '')) {
    return <FileVideo className="w-5 h-5 text-red-400" />;
  }
  if (['mp3', 'wav', 'ogg', 'flac'].includes(ext || '')) {
    return <FileAudio className="w-5 h-5 text-green-400" />;
  }
  if (['doc', 'docx', 'pdf', 'txt', 'md'].includes(ext || '')) {
    return <FileText className="w-5 h-5 text-blue-400" />;
  }
  return <File className="w-5 h-5 text-gray-400" />;
}

function formatSize(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function isVideoFile(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase();
  return VIDEO_EXTENSIONS.includes(ext || '');
}

// Stage configuration for display
const stageConfig: Record<ProcessingStage, { label: string; icon: React.ReactNode; color: string; bgColor: string }> = {
  in_queue: { label: "In Queue", icon: <Clock className="w-4 h-4" />, color: "text-slate-600", bgColor: "bg-slate-100" },
  uploaded: { label: "Uploaded", icon: <Upload className="w-4 h-4" />, color: "text-blue-600", bgColor: "bg-blue-100" },
  ready_to_publish: { label: "Ready to Publish", icon: <CheckCircle2 className="w-4 h-4" />, color: "text-amber-600", bgColor: "bg-amber-100" },
  published: { label: "Published", icon: <Send className="w-4 h-4" />, color: "text-green-600", bgColor: "bg-green-100" },
  ready_for_clips: { label: "Ready for Clips", icon: <Scissors className="w-4 h-4" />, color: "text-purple-600", bgColor: "bg-purple-100" },
};

// Available companies (multi-tenant)
const COMPANIES = [
  { id: 'patching', name: 'Patching to Health' },
  { id: 'globalr', name: 'Global Realtor' },
  { id: 'threea', name: '3A Infrastructure' },
  { id: 'truth', name: 'Truth & Health' },
  { id: 'zoe', name: 'Zoe' },
];

// Hook: Fetch inventory stats
function useInventoryStats(companyId: string) {
  return useQuery<InventoryStats>({
    queryKey: ['/api/inventory/stats', companyId],
    queryFn: async () => {
      const res = await fetch(`/api/inventory/stats?company=${companyId}`, { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to fetch inventory stats');
      return res.json();
    },
  });
}

// Hook: Fetch videos by processing stage
function useVideosByStage(stage: ProcessingStage, companyId: string) {
  return useQuery<Video[]>({
    queryKey: ['/api/inventory/videos', stage, companyId],
    queryFn: async () => {
      const res = await fetch(`/api/inventory/videos?stage=${stage}&company=${companyId}`, { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to fetch videos');
      return res.json();
    },
  });
}

// Hook: Fetch video categories
function useVideoCategories() {
  return useQuery<VideoCategory[]>({
    queryKey: ['/api/video-categories'],
    queryFn: async () => {
      const res = await fetch('/api/video-categories', { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to fetch categories');
      return res.json();
    },
  });
}

// Hook: Create video category
function useCreateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      const res = await fetch('/api/video-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Failed to create category');
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/video-categories'] });
    },
  });
}

// Hook: Add video to inventory from cloud
function useAddToInventory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: {
      name: string;
      sourceUrl: string;
      sourceProvider: string;
      categoryId?: number;
      companyId?: string;
    }) => {
      const res = await fetch('/api/inventory/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Failed to add video to inventory');
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/stats'] });
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/videos'] });
    },
  });
}

// Hook: Extract captions via n8n webhook
function useExtractCaptions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (videoId: number) => {
      const res = await fetch(`/api/inventory/videos/${videoId}/extract-captions`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Failed to start caption extraction');
      return res.json();
    },
    onSuccess: (_, videoId) => {
      queryClient.invalidateQueries({ queryKey: ['/api/inventory/videos'] });
      queryClient.invalidateQueries({ queryKey: ['/api/videos', videoId] });
    },
  });
}

// Component: Video File Browser (Dropbox with video filter)
function VideoFileBrowser({
  onSelectVideos,
  onClose,
  selectedVideos,
  setSelectedVideos
}: {
  onSelectVideos: (videos: DropboxFile[]) => void;
  onClose: () => void;
  selectedVideos: DropboxFile[];
  setSelectedVideos: (videos: DropboxFile[]) => void;
}) {
  const [currentPath, setCurrentPath] = useState('');
  const [pathHistory, setPathHistory] = useState<string[]>(['']);
  const [showOnlyVideos, setShowOnlyVideos] = useState(true);

  const { data: files = [], isLoading, error, refetch } = useQuery<DropboxFile[]>({
    queryKey: ['/api/dropbox/files', currentPath],
    queryFn: async () => {
      const response = await fetch(`/api/dropbox/files?path=${encodeURIComponent(currentPath)}`, {
        credentials: 'include'
      });
      if (!response.ok) throw new Error('Failed to load files');
      return response.json();
    },
  });

  const navigateToFolder = (path: string) => {
    setPathHistory(prev => [...prev, currentPath]);
    setCurrentPath(path);
  };

  const goBack = () => {
    if (pathHistory.length > 1) {
      const newHistory = [...pathHistory];
      const previousPath = newHistory.pop() || '';
      setPathHistory(newHistory);
      setCurrentPath(previousPath);
    }
  };

  const goHome = () => {
    setPathHistory(['']);
    setCurrentPath('');
  };

  const toggleVideoSelection = (file: DropboxFile) => {
    const isSelected = selectedVideos.some(v => v.path === file.path);
    if (isSelected) {
      setSelectedVideos(selectedVideos.filter(v => v.path !== file.path));
    } else {
      setSelectedVideos([...selectedVideos, file]);
    }
  };

  const folders = files.filter(f => f.type === 'folder');
  const videoFiles = files.filter(f => f.type === 'file' && isVideoFile(f.name));
  const otherFiles = files.filter(f => f.type === 'file' && !isVideoFile(f.name));
  const displayFiles = showOnlyVideos ? videoFiles : [...videoFiles, ...otherFiles];

  return (
    <Card className="border-slate-200">
      <CardHeader className="flex flex-row items-center justify-between gap-4 pb-4">
        <CardTitle className="text-lg flex items-center gap-2">
          <FolderOpen className="w-5 h-5 text-primary" />
          Select Videos from Dropbox
        </CardTitle>
        <Button size="icon" variant="ghost" onClick={onClose}>
          <X className="w-4 h-4" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-2 p-2 bg-slate-100 rounded-lg">
          <Button size="icon" variant="ghost" onClick={goHome} disabled={currentPath === ''}>
            <Home className="w-4 h-4" />
          </Button>
          <Button size="icon" variant="ghost" onClick={goBack} disabled={pathHistory.length <= 1}>
            <ChevronRight className="w-4 h-4 rotate-180" />
          </Button>
          <div className="flex-1 text-sm text-slate-600 truncate px-2">
            {currentPath || '/'}
          </div>
          <Button size="icon" variant="ghost" onClick={() => refetch()}>
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant={showOnlyVideos ? "default" : "outline"}
            size="sm"
            onClick={() => setShowOnlyVideos(true)}
          >
            <Filter className="w-4 h-4 mr-1" />
            Videos Only
          </Button>
          <Button
            variant={!showOnlyVideos ? "default" : "outline"}
            size="sm"
            onClick={() => setShowOnlyVideos(false)}
          >
            All Files
          </Button>
          {selectedVideos.length > 0 && (
            <Badge variant="secondary" className="ml-auto">
              {selectedVideos.length} selected
            </Badge>
          )}
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
          </div>
        ) : error ? (
          <div className="text-center py-12 text-red-500">
            <p>Failed to load files. Make sure Dropbox is connected.</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => refetch()}>
              Try Again
            </Button>
          </div>
        ) : (
          <ScrollArea className="h-[300px]">
            <div className="space-y-1">
              {folders.map((folder) => (
                <div
                  key={folder.id}
                  className="flex items-center justify-between p-2 rounded-lg hover:bg-slate-50 cursor-pointer group"
                  onClick={() => navigateToFolder(folder.path)}
                >
                  <div className="flex items-center gap-3">
                    <Folder className="w-5 h-5 text-blue-400" />
                    <span className="text-sm">{folder.name}</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              ))}
              {displayFiles.map((file) => {
                const isVideo = isVideoFile(file.name);
                const isSelected = selectedVideos.some(v => v.path === file.path);
                return (
                  <div
                    key={file.id}
                    className={`flex items-center justify-between p-2 rounded-lg cursor-pointer transition-colors ${
                      isSelected ? 'bg-primary/10 border border-primary/30' : 'hover:bg-slate-50'
                    } ${!isVideo ? 'opacity-50' : ''}`}
                    onClick={() => isVideo && toggleVideoSelection(file)}
                  >
                    <div className="flex items-center gap-3">
                      {isSelected ? (
                        <div className="w-5 h-5 rounded-full bg-primary flex items-center justify-center">
                          <Check className="w-3 h-3 text-white" />
                        </div>
                      ) : (
                        getFileIcon(file.name)
                      )}
                      <span className="text-sm">{file.name}</span>
                    </div>
                    <span className="text-xs text-slate-500">{formatSize(file.size)}</span>
                  </div>
                );
              })}
              {files.length === 0 && (
                <div className="text-center py-8 text-slate-500">
                  <Folder className="w-12 h-12 mx-auto mb-2 opacity-30" />
                  <p>This folder is empty</p>
                </div>
              )}
              {showOnlyVideos && videoFiles.length === 0 && folders.length > 0 && (
                <div className="text-center py-4 text-slate-500 text-sm">
                  No video files in this folder. Browse subfolders above.
                </div>
              )}
            </div>
          </ScrollArea>
        )}

        <div className="flex items-center justify-between pt-4 border-t border-slate-200">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={() => onSelectVideos(selectedVideos)}
            disabled={selectedVideos.length === 0}
          >
            <Plus className="w-4 h-4 mr-2" />
            Add {selectedVideos.length} Video{selectedVideos.length !== 1 ? 's' : ''} to Inventory
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// Component: Video Card for list
function VideoCard({ video, onExtractCaptions, isExtracting }: {
  video: Video;
  onExtractCaptions: () => void;
  isExtracting: boolean;
}) {
  const [, setLocation] = useLocation();
  const stage = (video.processingStage || 'in_queue') as ProcessingStage;
  const config = stageConfig[stage];

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm hover:shadow-md transition-all"
    >
      <div className="aspect-video bg-slate-100 relative overflow-hidden">
        {video.thumbnailUrl ? (
          <img src={video.thumbnailUrl} alt={video.title || "Thumbnail"} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 bg-slate-50">
            <VideoIcon className="w-12 h-12 mb-2 opacity-50" />
            <span className="text-sm font-medium">No Thumbnail</span>
          </div>
        )}
        <div className="absolute top-3 right-3">
          <Badge className={`${config.bgColor} ${config.color} border-0`}>
            {config.icon}
            <span className="ml-1">{config.label}</span>
          </Badge>
        </div>
      </div>

      <div className="p-4 space-y-3">
        <div>
          <h3 className="font-semibold text-slate-900 line-clamp-1">
            {video.title || video.originalFilename}
          </h3>
          {video.sourceUrl && (
            <p className="text-xs text-slate-500 truncate mt-1">
              Source: {video.sourceUrl}
            </p>
          )}
        </div>

        {video.videoHashtags && (
          <div className="flex flex-wrap gap-1">
            {video.videoHashtags.split(',').slice(0, 3).map((tag, i) => (
              <Badge key={i} variant="outline" className="text-xs">
                #{tag.trim()}
              </Badge>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between pt-3 border-t border-slate-100">
          <div className="flex items-center gap-1 text-xs text-slate-400">
            <Calendar className="w-3.5 h-3.5" />
            {video.createdAt ? format(new Date(video.createdAt), 'MMM d, yyyy') : 'Unknown'}
          </div>

          <div className="flex items-center gap-2">
            {stage === 'in_queue' && !video.transcript && (
              <Button
                size="sm"
                variant="outline"
                onClick={(e) => {
                  e.stopPropagation();
                  onExtractCaptions();
                }}
                disabled={isExtracting}
              >
                {isExtracting ? (
                  <Loader2 className="w-3 h-3 animate-spin mr-1" />
                ) : (
                  <FileText className="w-3 h-3 mr-1" />
                )}
                Get Captions
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => setLocation(`/videos/${video.id}`)}
            >
              Edit <ArrowRight className="w-3 h-3 ml-1" />
            </Button>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

// Main Component
export default function VideoInventory() {
  const { user, isLoading: authLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();

  const [activeTab, setActiveTab] = useState<ProcessingStage>('in_queue');
  const [companyId, setCompanyId] = useState('patching');
  const [showFileBrowser, setShowFileBrowser] = useState(false);
  const [selectedVideos, setSelectedVideos] = useState<DropboxFile[]>([]);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [showCategoryDialog, setShowCategoryDialog] = useState(false);
  const [extractingVideoId, setExtractingVideoId] = useState<number | null>(null);

  const { data: stats, isLoading: statsLoading } = useInventoryStats(companyId);
  const { data: videos, isLoading: videosLoading } = useVideosByStage(activeTab, companyId);
  const { data: categories } = useVideoCategories();

  const addToInventoryMutation = useAddToInventory();
  const createCategoryMutation = useCreateCategory();
  const extractCaptionsMutation = useExtractCaptions();

  const isSearchOnly = user?.role === "search";

  if (authLoading || statsLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-16 h-16 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
          <p className="text-muted-foreground font-medium animate-pulse">Loading inventory...</p>
        </div>
      </div>
    );
  }

  if (isSearchOnly) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-center p-8 bg-white rounded-2xl border border-slate-200 shadow-sm max-w-md">
          <h2 className="text-2xl font-bold text-slate-900 mb-2">Access Denied</h2>
          <p className="text-slate-500">Your account only has search access.</p>
        </div>
      </div>
    );
  }

  const handleAddVideos = async (videos: DropboxFile[]) => {
    for (const video of videos) {
      try {
        await addToInventoryMutation.mutateAsync({
          name: video.name,
          sourceUrl: video.path,
          sourceProvider: 'dropbox',
          companyId: companyId,
        });
      } catch (error) {
        console.error('Failed to add video:', video.name, error);
      }
    }
    setSelectedVideos([]);
    setShowFileBrowser(false);
    toast({
      title: "Videos Added",
      description: `${videos.length} video(s) added to ${COMPANIES.find(c => c.id === companyId)?.name || companyId} inventory.`,
    });
  };

  const handleExtractCaptions = async (videoId: number) => {
    setExtractingVideoId(videoId);
    try {
      await extractCaptionsMutation.mutateAsync(videoId);
      toast({
        title: "Caption Extraction Started",
        description: "Captions will be ready in about 30 seconds.",
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Failed to Extract Captions",
        description: "Please try again.",
      });
    } finally {
      setExtractingVideoId(null);
    }
  };

  const handleCreateCategory = async () => {
    if (!newCategoryName.trim()) return;
    try {
      await createCategoryMutation.mutateAsync(newCategoryName.trim());
      setNewCategoryName('');
      setShowCategoryDialog(false);
      toast({
        title: "Category Created",
        description: `"${newCategoryName}" has been added.`,
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Failed to Create Category",
      });
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-20">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center text-primary">
              <VideoIcon className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900 font-display">Video Inventory</h1>
              <p className="text-sm text-slate-500">
                {stats?.total || 0} videos total
              </p>
            </div>
            <Select value={companyId} onValueChange={setCompanyId}>
              <SelectTrigger className="w-[180px] ml-4">
                <SelectValue placeholder="Select company" />
              </SelectTrigger>
              <SelectContent>
                {COMPANIES.map(c => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={() => setShowFileBrowser(true)}>
              <FolderOpen className="w-4 h-4 mr-2" />
              Browse Dropbox
            </Button>
            <Link href="/upload">
              <Button>
                <Plus className="w-4 h-4 mr-2" />
                Upload New
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* File Browser Dialog */}
      {showFileBrowser && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl">
            <VideoFileBrowser
              onSelectVideos={handleAddVideos}
              onClose={() => {
                setShowFileBrowser(false);
                setSelectedVideos([]);
              }}
              selectedVideos={selectedVideos}
              setSelectedVideos={setSelectedVideos}
            />
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as ProcessingStage)}>
          <TabsList className="w-full justify-start gap-1 bg-white border border-slate-200 p-1 rounded-xl mb-6 overflow-x-auto">
            {(Object.keys(stageConfig) as ProcessingStage[]).map((stage) => {
              const config = stageConfig[stage];
              const count = stats?.[stage] || 0;
              return (
                <TabsTrigger
                  key={stage}
                  value={stage}
                  className="flex items-center gap-2 px-4 py-2 data-[state=active]:bg-slate-100 rounded-lg whitespace-nowrap"
                >
                  <span className={config.color}>{config.icon}</span>
                  <span>{config.label}</span>
                  <Badge
                    variant="secondary"
                    className={`ml-1 ${activeTab === stage ? config.bgColor + ' ' + config.color : ''}`}
                  >
                    {count}
                  </Badge>
                </TabsTrigger>
              );
            })}
          </TabsList>

          {(Object.keys(stageConfig) as ProcessingStage[]).map((stage) => (
            <TabsContent key={stage} value={stage}>
              {videosLoading ? (
                <div className="flex items-center justify-center py-20">
                  <Loader2 className="w-8 h-8 animate-spin text-slate-400" />
                </div>
              ) : !videos || videos.length === 0 ? (
                <div className="text-center py-20 bg-white rounded-2xl border border-slate-200">
                  <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4 text-slate-300">
                    {stageConfig[stage].icon}
                  </div>
                  <h3 className="text-lg font-semibold text-slate-900 mb-2">
                    No videos {stageConfig[stage].label.toLowerCase()}
                  </h3>
                  <p className="text-slate-500 max-w-sm mx-auto">
                    {stage === 'in_queue'
                      ? "Browse your cloud storage to add videos to the queue."
                      : "Videos will appear here as they progress through the workflow."}
                  </p>
                  {stage === 'in_queue' && (
                    <Button className="mt-4" onClick={() => setShowFileBrowser(true)}>
                      <FolderOpen className="w-4 h-4 mr-2" />
                      Browse Dropbox
                    </Button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {videos.map((video) => (
                    <VideoCard
                      key={video.id}
                      video={video}
                      onExtractCaptions={() => handleExtractCaptions(video.id)}
                      isExtracting={extractingVideoId === video.id}
                    />
                  ))}
                </div>
              )}
            </TabsContent>
          ))}
        </Tabs>

        {/* Category Management Section */}
        <div className="mt-12">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-900">Categories</h2>
            <Dialog open={showCategoryDialog} onOpenChange={setShowCategoryDialog}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm">
                  <Plus className="w-4 h-4 mr-1" />
                  Add Category
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Create New Category</DialogTitle>
                </DialogHeader>
                <div className="py-4">
                  <Label htmlFor="category-name">Category Name</Label>
                  <Input
                    id="category-name"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    placeholder="e.g., Tutorials, Vlogs, Reviews"
                    className="mt-2"
                  />
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setShowCategoryDialog(false)}>
                    Cancel
                  </Button>
                  <Button
                    onClick={handleCreateCategory}
                    disabled={!newCategoryName.trim() || createCategoryMutation.isPending}
                  >
                    {createCategoryMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                    Create
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
          <div className="flex flex-wrap gap-2">
            {categories?.map((cat) => (
              <Badge key={cat.id} variant="outline" className="px-3 py-1">
                <Tag className="w-3 h-3 mr-1" />
                {cat.name}
              </Badge>
            )) || (
              <p className="text-sm text-slate-500">No categories yet. Create one to organize your videos.</p>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
