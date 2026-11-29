import { useState, useRef, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search, Loader2, Play, Clock, MessageCircle, X, ExternalLink } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface VideoChunk {
  id: string;
  content: string;
  similarity: number;
  metadata: {
    youtube_video_id?: string;
    youtube_url?: string;
    title?: string;
    start_time?: number;
    end_time?: number;
    category?: string;
  };
}

interface SearchResult {
  chunks: VideoChunk[];
  query: string;
  total: number;
}

interface Message {
  id: string;
  type: 'user' | 'assistant';
  content: string;
  videoResults?: VideoChunk[];
  timestamp: Date;
}

const COMPANIES = [
  { id: 'patching', name: 'Patching to Health' },
  { id: 'globalr', name: 'Global Realtor' },
  { id: 'threea', name: '3A Infrastructure' },
  { id: 'truth', name: 'Truth & Health' },
  { id: 'zoe', name: 'Zoe' },
];

export default function AskVideo() {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedVideo, setSelectedVideo] = useState<VideoChunk | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();

  // Read companyId from URL params (e.g., ?companyid=patching)
  const getCompanyFromUrl = () => {
    const params = new URLSearchParams(window.location.search);
    return params.get('companyid') || params.get('company') || 'patching';
  };

  const [companyId, setCompanyId] = useState(getCompanyFromUrl);

  // Update URL when company changes
  const handleCompanyChange = (newCompanyId: string) => {
    setCompanyId(newCompanyId);
    const url = new URL(window.location.href);
    url.searchParams.set('companyid', newCompanyId);
    window.history.replaceState({}, '', url.toString());
  };

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const formatTime = (seconds?: number) => {
    if (!seconds) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const getYouTubeEmbedUrl = (chunk: VideoChunk) => {
    const videoId = chunk.metadata.youtube_video_id;
    const start = Math.floor(chunk.metadata.start_time || 0);
    if (!videoId) return null;
    return `https://www.youtube.com/embed/${videoId}?start=${start}&autoplay=1`;
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || searching) return;

    const userMessage: Message = {
      id: Date.now().toString(),
      type: 'user',
      content: query.trim(),
      timestamp: new Date()
    };
    setMessages(prev => [...prev, userMessage]);
    setQuery("");
    setSearching(true);

    try {
      const response = await fetch("/api/rag/youtube-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ query: userMessage.content, companyId, limit: 5 }),
      });

      if (!response.ok) {
        throw new Error("Search failed");
      }

      const data: SearchResult = await response.json();

      const assistantMessage: Message = {
        id: (Date.now() + 1).toString(),
        type: 'assistant',
        content: data.chunks.length > 0
          ? `I found ${data.chunks.length} relevant video segment${data.chunks.length !== 1 ? 's' : ''} that answer your question:`
          : "I couldn't find any videos that match your question. Try rephrasing or asking about a different topic.",
        videoResults: data.chunks,
        timestamp: new Date()
      };
      setMessages(prev => [...prev, assistantMessage]);

    } catch (error: any) {
      toast({
        title: "Search failed",
        description: error.message,
        variant: "destructive",
      });

      const errorMessage: Message = {
        id: (Date.now() + 1).toString(),
        type: 'assistant',
        content: "Sorry, I encountered an error searching the video library. Please try again.",
        timestamp: new Date()
      };
      setMessages(prev => [...prev, errorMessage]);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="flex h-[calc(100vh-4rem)] bg-gradient-to-br from-slate-50 to-slate-100">
      {/* Chat Panel */}
      <div className="flex-1 flex flex-col max-w-4xl mx-auto p-4">
        <Card className="flex-1 flex flex-col shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-t-lg">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <MessageCircle className="w-5 h-5" />
                Ask a Video
              </CardTitle>
              <Select value={companyId} onValueChange={handleCompanyChange}>
                <SelectTrigger className="w-[160px] bg-white/20 border-white/30 text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COMPANIES.map(c => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-sm text-blue-100">
              Ask any question and I'll find the exact moment in a video that answers it
            </p>
          </CardHeader>

          <CardContent className="flex-1 flex flex-col p-0">
            {/* Messages */}
            <ScrollArea className="flex-1 p-4" ref={scrollRef}>
              {messages.length === 0 && (
                <div className="text-center py-12 text-gray-500">
                  <Play className="w-12 h-12 mx-auto mb-4 text-gray-300" />
                  <p className="text-lg font-medium">Ask me anything about our videos</p>
                  <p className="text-sm mt-2">I'll find the exact timestamp where your answer is</p>
                  <div className="mt-6 space-y-2">
                    <p className="text-xs text-gray-400">Try asking:</p>
                    <div className="flex flex-wrap justify-center gap-2">
                      {["How do I set up automation?", "What is n8n?", "Best practices for AI agents"].map(q => (
                        <Button
                          key={q}
                          variant="outline"
                          size="sm"
                          onClick={() => setQuery(q)}
                          className="text-xs"
                        >
                          {q}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-4">
                {messages.map((msg) => (
                  <div key={msg.id} className={`flex ${msg.type === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[80%] ${msg.type === 'user' ? 'order-2' : ''}`}>
                      <div className={`rounded-lg p-3 ${
                        msg.type === 'user'
                          ? 'bg-blue-600 text-white'
                          : 'bg-white border shadow-sm'
                      }`}>
                        <p>{msg.content}</p>
                      </div>

                      {/* Video Results */}
                      {msg.videoResults && msg.videoResults.length > 0 && (
                        <div className="mt-3 space-y-2">
                          {msg.videoResults.map((chunk, idx) => (
                            <Card
                              key={chunk.id || idx}
                              className="cursor-pointer hover:shadow-md transition-shadow border-l-4 border-l-blue-500"
                              onClick={() => setSelectedVideo(chunk)}
                            >
                              <CardContent className="p-3">
                                <div className="flex items-start gap-3">
                                  <div className="w-20 h-14 bg-gray-900 rounded flex items-center justify-center flex-shrink-0">
                                    <Play className="w-6 h-6 text-white" />
                                  </div>
                                  <div className="flex-1 min-w-0">
                                    <h4 className="font-medium text-sm truncate">
                                      {chunk.metadata.title || "Video"}
                                    </h4>
                                    <div className="flex items-center gap-2 mt-1">
                                      <Badge variant="outline" className="text-xs font-mono">
                                        <Clock className="w-3 h-3 mr-1" />
                                        {formatTime(chunk.metadata.start_time)}
                                      </Badge>
                                      <Badge variant="secondary" className="text-xs">
                                        {Math.round(chunk.similarity * 100)}% match
                                      </Badge>
                                    </div>
                                    <p className="text-xs text-gray-600 mt-1 line-clamp-2">
                                      {chunk.content}
                                    </p>
                                  </div>
                                </div>
                              </CardContent>
                            </Card>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}

                {searching && (
                  <div className="flex justify-start">
                    <div className="bg-white border rounded-lg p-3 shadow-sm flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                      <span className="text-gray-600">Searching videos...</span>
                    </div>
                  </div>
                )}
              </div>
            </ScrollArea>

            {/* Input */}
            <div className="p-4 border-t bg-white">
              <form onSubmit={handleSearch} className="flex gap-2">
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Ask a question about our videos..."
                  disabled={searching}
                  className="flex-1"
                />
                <Button type="submit" disabled={searching || !query.trim()}>
                  {searching ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Search className="w-4 h-4" />
                  )}
                </Button>
              </form>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Video Player Modal */}
      {selectedVideo && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between p-4 border-b">
              <div>
                <h3 className="font-semibold">{selectedVideo.metadata.title || "Video"}</h3>
                <p className="text-sm text-gray-500">
                  Starting at {formatTime(selectedVideo.metadata.start_time)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {selectedVideo.metadata.youtube_url && (
                  <a
                    href={`${selectedVideo.metadata.youtube_url}&t=${Math.floor(selectedVideo.metadata.start_time || 0)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 hover:text-blue-800"
                  >
                    <ExternalLink className="w-5 h-5" />
                  </a>
                )}
                <Button variant="ghost" size="icon" onClick={() => setSelectedVideo(null)}>
                  <X className="w-5 h-5" />
                </Button>
              </div>
            </div>
            <div className="aspect-video">
              {getYouTubeEmbedUrl(selectedVideo) ? (
                <iframe
                  src={getYouTubeEmbedUrl(selectedVideo)!}
                  className="w-full h-full"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <div className="w-full h-full bg-gray-900 flex items-center justify-center text-white">
                  <p>Video not available</p>
                </div>
              )}
            </div>
            <div className="p-4 bg-gray-50 border-t">
              <p className="text-sm text-gray-700">
                <strong>Transcript excerpt:</strong> {selectedVideo.content}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
