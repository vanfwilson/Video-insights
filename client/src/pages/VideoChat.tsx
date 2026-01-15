import { useState, useEffect, useRef } from "react";
import { useRoute, useLocation } from "wouter";
import { useVideo } from "@/hooks/use-videos";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Loader2, ArrowLeft, Send, MessageSquare, Plus,
  Clock, Youtube, Trash2, X
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { Video } from "@shared/schema";

interface VideoQAMessage {
  role: "user" | "assistant";
  content: string;
  timestamp?: string;
  citations?: Array<{
    startTime: number;
    endTime: number;
    text: string;
  }>;
}

interface Conversation {
  id: number;
  videoId: number;
  userId: string;
  title: string | null;
  messages: VideoQAMessage[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export default function VideoChat() {
  const [, params] = useRoute("/videos/:id/chat");
  const id = parseInt(params?.id || "0");
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { user, isLoading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [messageInput, setMessageInput] = useState("");

  const { data: video, isLoading } = useVideo(id);

  // Fetch conversations for this video
  const { data: conversations = [], isLoading: conversationsLoading } = useQuery<Conversation[]>({
    queryKey: ["/api/videos", id, "conversations"],
    queryFn: async () => {
      const res = await fetch(`/api/videos/${id}/conversations`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch conversations");
      return res.json();
    },
    enabled: !!id,
  });

  // Find active conversation
  const activeConversation = conversations.find(c => c.id === activeConversationId);

  // Create new conversation
  const createConversationMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/videos/${id}/conversations`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || "Failed to create conversation");
      }
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/videos", id, "conversations"] });
      setActiveConversationId(data.id);
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  // Send message
  const sendMessageMutation = useMutation({
    mutationFn: async (message: string) => {
      if (!activeConversationId) throw new Error("No active conversation");
      const res = await fetch(`/api/videos/${id}/conversations/${activeConversationId}/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || "Failed to send message");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/videos", id, "conversations"] });
      setMessageInput("");
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  // Delete conversation
  const deleteConversationMutation = useMutation({
    mutationFn: async (conversationId: number) => {
      const res = await fetch(`/api/videos/${id}/conversations/${conversationId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete conversation");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/videos", id, "conversations"] });
      if (activeConversationId === deleteConversationMutation.variables) {
        setActiveConversationId(null);
      }
    },
  });

  // Auto-scroll to bottom when messages update
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeConversation?.messages]);

  // Set first conversation as active if none selected
  useEffect(() => {
    if (!activeConversationId && conversations.length > 0) {
      setActiveConversationId(conversations[0].id);
    }
  }, [conversations, activeConversationId]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageInput.trim() || sendMessageMutation.isPending) return;
    sendMessageMutation.mutate(messageInput.trim());
  };

  const handleNewConversation = () => {
    createConversationMutation.mutate();
  };

  if (authLoading || isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }

  if (!video) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex items-center justify-center">
        <div className="text-center p-8">
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-2">Video not found</h2>
          <Button onClick={() => setLocation("/")} data-testid="button-go-home">
            Go Home
          </Button>
        </div>
      </div>
    );
  }

  if (!video.transcript) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 flex items-center justify-center">
        <div className="text-center p-8 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm max-w-md">
          <MessageSquare className="w-12 h-12 mx-auto mb-4 text-muted-foreground" />
          <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100 mb-2">Transcript Required</h2>
          <p className="text-slate-500 dark:text-slate-400 mb-4">
            This video needs a transcript before you can ask questions about it.
          </p>
          <Button onClick={() => setLocation(`/videos/${id}`)} data-testid="button-go-editor">
            Go to Video Editor
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      {/* Header */}
      <header className="bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 sticky top-0 z-10 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex justify-between items-center gap-4">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setLocation(`/videos/${id}`)}
              data-testid="button-back"
            >
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 font-display flex items-center gap-2">
                <MessageSquare className="w-5 h-5 text-primary" />
                Ask Video
              </h1>
              <p className="text-sm text-muted-foreground truncate max-w-xs">{video.title || video.originalFilename}</p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={handleNewConversation}
            disabled={createConversationMutation.isPending}
            data-testid="button-new-conversation"
          >
            <Plus className="w-4 h-4 mr-1" />
            New Chat
          </Button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 h-[calc(100vh-180px)]">
          {/* Sidebar - Conversations List */}
          <div className="lg:col-span-1">
            <Card className="h-full">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-medium">Conversations</CardTitle>
              </CardHeader>
              <CardContent className="p-2">
                <ScrollArea className="h-[calc(100vh-320px)]">
                  {conversationsLoading ? (
                    <div className="flex justify-center py-4">
                      <Loader2 className="w-5 h-5 animate-spin" />
                    </div>
                  ) : conversations.length === 0 ? (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      <MessageSquare className="w-8 h-8 mx-auto mb-2 opacity-50" />
                      <p>No conversations yet</p>
                      <p className="text-xs mt-1">Start a new chat to ask questions</p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {conversations.map((conv) => (
                        <div
                          key={conv.id}
                          className={cn(
                            "group p-3 rounded-lg cursor-pointer transition-all",
                            activeConversationId === conv.id
                              ? "bg-primary/10 border border-primary/20"
                              : "hover:bg-slate-100 dark:hover:bg-slate-800"
                          )}
                          onClick={() => setActiveConversationId(conv.id)}
                          data-testid={`conversation-${conv.id}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-sm truncate">
                                {conv.title || "New conversation"}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {conv.messages?.length || 0} messages
                              </p>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 opacity-0 group-hover:opacity-100"
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteConversationMutation.mutate(conv.id);
                              }}
                              data-testid={`delete-conversation-${conv.id}`}
                            >
                              <Trash2 className="w-3 h-3" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </div>

          {/* Main Chat Area */}
          <div className="lg:col-span-3">
            <Card className="h-full flex flex-col">
              {/* Video Preview (Collapsed) */}
              {video.youtubeId && (
                <div className="p-4 border-b">
                  <div className="flex items-center gap-3">
                    <div className="w-24 h-14 bg-slate-900 rounded overflow-hidden flex-shrink-0">
                      <img
                        src={video.thumbnailUrl || `https://img.youtube.com/vi/${video.youtubeId}/mqdefault.jpg`}
                        alt={video.title || "Video thumbnail"}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm truncate">{video.title}</p>
                      <a
                        href={`https://youtube.com/watch?v=${video.youtubeId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-primary hover:underline flex items-center gap-1"
                      >
                        <Youtube className="w-3 h-3" />
                        Watch on YouTube
                      </a>
                    </div>
                  </div>
                </div>
              )}

              {/* Messages */}
              <ScrollArea className="flex-1 p-4">
                {!activeConversation ? (
                  <div className="h-full flex items-center justify-center">
                    <div className="text-center">
                      <MessageSquare className="w-12 h-12 mx-auto mb-4 text-muted-foreground opacity-50" />
                      <h3 className="font-medium text-lg mb-2">Ask questions about this video</h3>
                      <p className="text-muted-foreground text-sm max-w-md">
                        Start a conversation to get AI-powered answers based on the video's transcript.
                        Ask about topics discussed, get summaries, or find specific information.
                      </p>
                      <Button
                        className="mt-4"
                        onClick={handleNewConversation}
                        disabled={createConversationMutation.isPending}
                      >
                        <Plus className="w-4 h-4 mr-2" />
                        Start Conversation
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {activeConversation.messages?.length === 0 && (
                      <div className="text-center py-8 text-muted-foreground">
                        <p className="text-sm">Ask a question about the video content</p>
                        <p className="text-xs mt-1">
                          Example: "What are the main topics discussed?" or "What was said about leadership?"
                        </p>
                      </div>
                    )}
                    {activeConversation.messages?.map((msg, idx) => (
                      <div
                        key={idx}
                        className={cn(
                          "flex gap-3",
                          msg.role === "user" ? "justify-end" : "justify-start"
                        )}
                      >
                        <div
                          className={cn(
                            "max-w-[80%] rounded-2xl px-4 py-3",
                            msg.role === "user"
                              ? "bg-primary text-primary-foreground"
                              : "bg-slate-100 dark:bg-slate-800"
                          )}
                        >
                          <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                          {msg.citations && msg.citations.length > 0 && (
                            <div className="mt-3 pt-2 border-t border-slate-200 dark:border-slate-700">
                              <p className="text-xs font-medium mb-1 opacity-70">Referenced timestamps:</p>
                              <div className="flex flex-wrap gap-1">
                                {msg.citations.map((citation, cidx) => (
                                  <Badge
                                    key={cidx}
                                    variant="outline"
                                    className="text-xs cursor-pointer hover:bg-primary/10"
                                    onClick={() => {
                                      if (video.youtubeId) {
                                        window.open(
                                          `https://youtube.com/watch?v=${video.youtubeId}&t=${Math.floor(citation.startTime)}s`,
                                          "_blank"
                                        );
                                      }
                                    }}
                                  >
                                    <Clock className="w-3 h-3 mr-1" />
                                    {formatTime(citation.startTime)}
                                  </Badge>
                                ))}
                              </div>
                            </div>
                          )}
                          {msg.timestamp && (
                            <p className="text-xs opacity-50 mt-2">
                              {new Date(msg.timestamp).toLocaleTimeString()}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                    {sendMessageMutation.isPending && (
                      <div className="flex justify-start">
                        <div className="bg-slate-100 dark:bg-slate-800 rounded-2xl px-4 py-3">
                          <div className="flex items-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span className="text-sm text-muted-foreground">Analyzing video content...</span>
                          </div>
                        </div>
                      </div>
                    )}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </ScrollArea>

              {/* Input */}
              {activeConversation && (
                <form onSubmit={handleSend} className="p-4 border-t">
                  <div className="flex gap-2">
                    <Input
                      value={messageInput}
                      onChange={(e) => setMessageInput(e.target.value)}
                      placeholder="Ask a question about the video..."
                      disabled={sendMessageMutation.isPending}
                      className="flex-1"
                      data-testid="input-message"
                    />
                    <Button
                      type="submit"
                      disabled={!messageInput.trim() || sendMessageMutation.isPending}
                      data-testid="button-send"
                    >
                      {sendMessageMutation.isPending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                    </Button>
                  </div>
                </form>
              )}
            </Card>
          </div>
        </div>
      </main>
    </div>
  );
}
