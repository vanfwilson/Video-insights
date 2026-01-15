import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Slider } from "@/components/ui/slider";
import {
    Play,
    Pause,
    Upload,
    Loader2,
    Sparkles,
    FileText,
    Image as ImageIcon,
    Send,
    Video,
    Clock,
    Hash,
    Tag,
    Save,
    RefreshCw,
    Check,
    X,
    Download,
    Settings,
    FolderOpen
} from 'lucide-react';
import { toast } from 'sonner';

import GoogleDrivePicker from '@/components/video/GoogleDrivePicker';
import DropboxPicker from '@/components/video/DropboxPicker';
import MetadataTemplateEditor, { applyTemplate } from '@/components/video/MetadataTemplateEditor';

// Helper function to convert seconds to SRT timestamp format
function secondsToSrtTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

// Helper function to parse SRT timestamp to seconds
function srtTimeToSeconds(srtTime) {
    const match = srtTime.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
    if (!match) return 0;
    return parseInt(match[1]) * 3600 + parseInt(match[2]) * 60 + parseInt(match[3]) + parseInt(match[4]) / 1000;
}

// Helper to format time for display
function formatTimeDisplay(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const frames = Math.floor((seconds % 1) * 30); // Assuming 30fps
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
    }
    return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
}

// Parse SRT and filter by time range
function filterCaptionsByTimeRange(srtText, startTime, endTime) {
    if (!srtText) return '';

    const blocks = srtText.split(/\n\n+/);
    const filteredBlocks = [];
    let newIndex = 1;

    for (const block of blocks) {
        const lines = block.trim().split('\n');
        if (lines.length < 2) continue;

        // Find the timestamp line
        const timestampLine = lines.find(line => line.includes('-->'));
        if (!timestampLine) continue;

        const [startStr, endStr] = timestampLine.split('-->').map(s => s.trim());
        const blockStart = srtTimeToSeconds(startStr);
        const blockEnd = srtTimeToSeconds(endStr);

        // Check if this caption block overlaps with our time range
        if (blockEnd >= startTime && blockStart <= endTime) {
            // Adjust timestamps relative to clip start
            const adjustedStart = Math.max(0, blockStart - startTime);
            const adjustedEnd = Math.min(endTime - startTime, blockEnd - startTime);

            // Get the text content (all lines after the timestamp)
            const timestampIndex = lines.findIndex(line => line.includes('-->'));
            const textLines = lines.slice(timestampIndex + 1).join('\n');

            filteredBlocks.push(
                `${newIndex}\n${secondsToSrtTime(adjustedStart)} --> ${secondsToSrtTime(adjustedEnd)}\n${textLines}`
            );
            newIndex++;
        }
    }

    return filteredBlocks.join('\n\n');
}

export default function VideoClipPublisher() {
    const queryClient = useQueryClient();
    const videoRef = useRef(null);

    // Video state
    const [selectedVideo, setSelectedVideo] = useState(null);
    const [videoUrl, setVideoUrl] = useState('');
    const [videoDuration, setVideoDuration] = useState(0);
    const [currentTime, setCurrentTime] = useState(0);
    const [isPlaying, setIsPlaying] = useState(false);

    // Timecode state
    const [startTime, setStartTime] = useState(0);
    const [endTime, setEndTime] = useState(0);
    const [startTimecode, setStartTimecode] = useState('00:00:00:00');
    const [endTimecode, setEndTimecode] = useState('00:00:00:00');

    // Caption state
    const [fullCaptions, setFullCaptions] = useState('');
    const [clippedCaptions, setClippedCaptions] = useState('');
    const [generatingCaptions, setGeneratingCaptions] = useState(false);
    const [captionsGenerated, setCaptionsGenerated] = useState(false);

    // Metadata state
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [hashtags, setHashtags] = useState('');
    const [categoryTags, setCategoryTags] = useState('');
    const [thumbnailUrl, setThumbnailUrl] = useState('');
    const [thumbnailPrompt, setThumbnailPrompt] = useState('');
    const [generatingThumbnail, setGeneratingThumbnail] = useState(false);

    // Template state
    const [activeTemplates, setActiveTemplates] = useState({});
    const [showTemplateEditor, setShowTemplateEditor] = useState(false);

    // Generation state
    const [generatingMetadata, setGeneratingMetadata] = useState({
        description: false,
        hashtags: false,
        categoryTags: false,
        thumbnail: false
    });

    // Import state
    const [activeImportTab, setActiveImportTab] = useState('upload');
    const [uploading, setUploading] = useState(false);

    // Load templates from localStorage
    useEffect(() => {
        const saved = localStorage.getItem('metadataTemplates');
        if (saved) {
            const templates = JSON.parse(saved);
            setActiveTemplates(templates);
        }
    }, []);

    // Update clipped captions when time range changes
    useEffect(() => {
        if (fullCaptions && startTime !== endTime) {
            const filtered = filterCaptionsByTimeRange(fullCaptions, startTime, endTime);
            setClippedCaptions(filtered);
        }
    }, [fullCaptions, startTime, endTime]);

    // Update timecode displays
    useEffect(() => {
        setStartTimecode(formatTimeDisplay(startTime));
    }, [startTime]);

    useEffect(() => {
        setEndTimecode(formatTimeDisplay(endTime));
    }, [endTime]);

    // Video event handlers
    const handleVideoLoad = (e) => {
        const duration = e.target.duration;
        setVideoDuration(duration);
        setEndTime(duration);
    };

    const handleTimeUpdate = (e) => {
        setCurrentTime(e.target.currentTime);
    };

    const togglePlayPause = () => {
        if (videoRef.current) {
            if (isPlaying) {
                videoRef.current.pause();
            } else {
                videoRef.current.play();
            }
            setIsPlaying(!isPlaying);
        }
    };

    const seekToTime = (time) => {
        if (videoRef.current) {
            videoRef.current.currentTime = time;
            setCurrentTime(time);
        }
    };

    // Parse timecode string to seconds
    const parseTimecode = (timecode) => {
        const parts = timecode.split(':').map(Number);
        if (parts.length === 4) {
            // HH:MM:SS:FF format
            return parts[0] * 3600 + parts[1] * 60 + parts[2] + parts[3] / 30;
        } else if (parts.length === 3) {
            // MM:SS:FF format
            return parts[0] * 60 + parts[1] + parts[2] / 30;
        }
        return 0;
    };

    const handleStartTimecodeChange = (value) => {
        setStartTimecode(value);
        const seconds = parseTimecode(value);
        if (seconds < endTime && seconds >= 0) {
            setStartTime(seconds);
            seekToTime(seconds);
        }
    };

    const handleEndTimecodeChange = (value) => {
        setEndTimecode(value);
        const seconds = parseTimecode(value);
        if (seconds > startTime && seconds <= videoDuration) {
            setEndTime(seconds);
        }
    };

    // Set current position as start or end
    const setStartFromCurrent = () => {
        if (currentTime < endTime) {
            setStartTime(currentTime);
        } else {
            toast.error('Start time must be before end time');
        }
    };

    const setEndFromCurrent = () => {
        if (currentTime > startTime) {
            setEndTime(currentTime);
        } else {
            toast.error('End time must be after start time');
        }
    };

    // Caption generation
    const handleGenerateCaptions = async () => {
        if (!videoUrl) {
            toast.error('Please load a video first');
            return;
        }

        setGeneratingCaptions(true);
        try {
            toast.info('Generating captions... This may take about 30 seconds.');

            const formData = new FormData();
            formData.append('video_url', videoUrl);
            formData.append('language_code', 'en');

            const response = await fetch('https://youtube-api.aiautomationauthority.com/transcribe', {
                method: 'POST',
                body: formData
            });

            const data = await response.json();

            if (data.success) {
                setFullCaptions(data.srt);
                setCaptionsGenerated(true);

                // Update clipped captions immediately
                const filtered = filterCaptionsByTimeRange(data.srt, startTime, endTime);
                setClippedCaptions(filtered);

                // Save captions to video entity if selected
                if (selectedVideo) {
                    await base44.entities.Video.update(selectedVideo.id, {
                        transcript_text: data.srt
                    });
                }

                toast.success('Captions generated successfully!');
            } else {
                throw new Error(data.error || 'Caption generation failed');
            }
        } catch (error) {
            toast.error('Caption generation failed: ' + error.message);
        } finally {
            setGeneratingCaptions(false);
        }
    };

    // AI Metadata generation
    const generateDescription = async () => {
        if (!clippedCaptions && !fullCaptions) {
            toast.error('Please generate captions first');
            return;
        }

        setGeneratingMetadata(prev => ({ ...prev, description: true }));
        try {
            const template = activeTemplates.description;
            const promptText = template
                ? applyTemplate(template, {
                    captions: clippedCaptions || fullCaptions,
                    title: title || selectedVideo?.title || 'Video',
                    category: categoryTags,
                    duration: Math.round(endTime - startTime),
                    startTime: formatTimeDisplay(startTime),
                    endTime: formatTimeDisplay(endTime)
                })
                : `Generate a compelling video description based on these captions:
${clippedCaptions || fullCaptions}

Include:
- Brief overview (2-3 sentences)
- Key takeaways (3-5 bullet points)
- Call to action
Make it professional and engaging.`;

            const result = await base44.integrations.Core.InvokeLLM({
                prompt: promptText,
                response_json_schema: {
                    type: 'object',
                    properties: {
                        description: { type: 'string' }
                    }
                }
            });

            setDescription(result.description);
            toast.success('Description generated!');
        } catch (error) {
            toast.error('Description generation failed: ' + error.message);
        } finally {
            setGeneratingMetadata(prev => ({ ...prev, description: false }));
        }
    };

    const generateHashtags = async () => {
        if (!title && !clippedCaptions && !fullCaptions) {
            toast.error('Please add a title or generate captions first');
            return;
        }

        setGeneratingMetadata(prev => ({ ...prev, hashtags: true }));
        try {
            const template = activeTemplates.hashtags;
            const promptText = template
                ? applyTemplate(template, {
                    captions: clippedCaptions || fullCaptions,
                    title: title || selectedVideo?.title || 'Video',
                    category: categoryTags
                })
                : `Generate 5-7 relevant hashtags for a video about:
Title: ${title || selectedVideo?.title || 'Video'}
Content: ${(clippedCaptions || fullCaptions)?.slice(0, 500)}

Format: #hashtag1 #hashtag2 #hashtag3`;

            const result = await base44.integrations.Core.InvokeLLM({
                prompt: promptText,
                response_json_schema: {
                    type: 'object',
                    properties: {
                        hashtags: { type: 'string' }
                    }
                }
            });

            setHashtags(result.hashtags);
            toast.success('Hashtags generated!');
        } catch (error) {
            toast.error('Hashtags generation failed: ' + error.message);
        } finally {
            setGeneratingMetadata(prev => ({ ...prev, hashtags: false }));
        }
    };

    const generateCategoryTags = async () => {
        if (!clippedCaptions && !fullCaptions) {
            toast.error('Please generate captions first');
            return;
        }

        setGeneratingMetadata(prev => ({ ...prev, categoryTags: true }));
        try {
            const template = activeTemplates.categoryTags;
            const promptText = template
                ? applyTemplate(template, {
                    captions: clippedCaptions || fullCaptions,
                    title: title
                })
                : `Based on this video content, suggest 5-10 relevant category/subject tags:
${(clippedCaptions || fullCaptions)?.slice(0, 1000)}

Provide tags in comma-separated format. Focus on topics, themes, and searchable keywords.`;

            const result = await base44.integrations.Core.InvokeLLM({
                prompt: promptText,
                response_json_schema: {
                    type: 'object',
                    properties: {
                        tags: { type: 'string' }
                    }
                }
            });

            setCategoryTags(result.tags);
            toast.success('Category tags generated!');
        } catch (error) {
            toast.error('Category tags generation failed: ' + error.message);
        } finally {
            setGeneratingMetadata(prev => ({ ...prev, categoryTags: false }));
        }
    };

    const generateThumbnailPromptAndImage = async () => {
        if (!title) {
            toast.error('Please add a title first');
            return;
        }

        setGeneratingThumbnail(true);
        try {
            // First generate the prompt
            const template = activeTemplates.thumbnail;
            const promptText = template
                ? applyTemplate(template, {
                    title: title,
                    category: categoryTags,
                    captions: (clippedCaptions || fullCaptions)?.slice(0, 300)
                })
                : `Professional YouTube thumbnail for a video titled "${title}". Modern, clean design with bold text overlay. Corporate style. High quality, eye-catching. 1280x720px.`;

            setThumbnailPrompt(promptText);

            // Then generate the image
            const result = await base44.integrations.Core.GenerateImage({
                prompt: promptText
            });

            setThumbnailUrl(result.url);
            toast.success('Thumbnail generated!');
        } catch (error) {
            toast.error('Thumbnail generation failed: ' + error.message);
        } finally {
            setGeneratingThumbnail(false);
        }
    };

    const regenerateThumbnail = async () => {
        if (!thumbnailPrompt) {
            toast.error('Please generate a thumbnail prompt first');
            return;
        }

        setGeneratingThumbnail(true);
        try {
            const result = await base44.integrations.Core.GenerateImage({
                prompt: thumbnailPrompt
            });

            setThumbnailUrl(result.url);
            toast.success('Thumbnail regenerated!');
        } catch (error) {
            toast.error('Thumbnail regeneration failed: ' + error.message);
        } finally {
            setGeneratingThumbnail(false);
        }
    };

    // Generate all metadata at once
    const generateAllMetadata = async () => {
        if (!clippedCaptions && !fullCaptions) {
            toast.error('Please generate captions first');
            return;
        }

        toast.info('Generating all metadata...');
        await Promise.all([
            generateDescription(),
            generateHashtags(),
            generateCategoryTags()
        ]);

        if (title) {
            await generateThumbnailPromptAndImage();
        }

        toast.success('All metadata generated!');
    };

    // File upload handler
    const handleVideoUpload = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setUploading(true);
        try {
            toast.info(`Uploading ${file.name}...`);
            const { file_url } = await base44.integrations.Core.UploadFile({ file });

            const video = await base44.entities.Video.create({
                title: file.name.replace(/\.[^/.]+$/, ''),
                file_url,
                status: 'draft'
            });

            setSelectedVideo(video);
            setVideoUrl(file_url);
            setTitle(file.name.replace(/\.[^/.]+$/, ''));
            toast.success('Video uploaded!');
            e.target.value = '';
        } catch (error) {
            toast.error('Upload failed: ' + error.message);
        } finally {
            setUploading(false);
        }
    };

    const handleVideoSelected = (video) => {
        setSelectedVideo(video);
        setVideoUrl(video.file_url || '');
        setTitle(video.title || '');
        if (video.transcript_text) {
            setFullCaptions(video.transcript_text);
            setCaptionsGenerated(true);
        }
    };

    // Save all changes
    const handleSave = async () => {
        if (!selectedVideo) {
            toast.error('No video selected');
            return;
        }

        try {
            await base44.entities.Video.update(selectedVideo.id, {
                title,
                description,
                transcript_text: fullCaptions,
                thumbnail_url: thumbnailUrl,
                hashtags: hashtags.split('#').filter(h => h.trim()).map(h => h.trim()),
                category_tags: categoryTags.split(',').map(t => t.trim()).filter(Boolean),
                clip_start_time: startTime,
                clip_end_time: endTime,
                clipped_captions: clippedCaptions,
                status: 'draft'
            });

            toast.success('Changes saved!');
            queryClient.invalidateQueries({ queryKey: ['videos'] });
        } catch (error) {
            toast.error('Save failed: ' + error.message);
        }
    };

    return (
        <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 p-6">
            <div className="max-w-7xl mx-auto">
                {/* Header */}
                <div className="mb-8">
                    <h1 className="text-4xl font-bold text-gray-900 mb-2">Video Clip Publisher</h1>
                    <p className="text-gray-600">
                        Import videos, generate captions, and create publishing metadata with AI
                    </p>
                </div>

                <div className="grid lg:grid-cols-3 gap-6">
                    {/* Left Column - Video Import & Player */}
                    <div className="lg:col-span-2 space-y-6">
                        {/* Video Import Section */}
                        {!videoUrl && (
                            <Card>
                                <CardHeader>
                                    <CardTitle>Import Video</CardTitle>
                                    <p className="text-sm text-gray-600">
                                        Upload a video file or import from cloud storage
                                    </p>
                                </CardHeader>
                                <CardContent>
                                    <Tabs value={activeImportTab} onValueChange={setActiveImportTab}>
                                        <TabsList className="grid w-full grid-cols-3">
                                            <TabsTrigger value="upload">
                                                <Upload className="w-4 h-4 mr-2" />
                                                Upload
                                            </TabsTrigger>
                                            <TabsTrigger value="gdrive">
                                                <FolderOpen className="w-4 h-4 mr-2" />
                                                Google Drive
                                            </TabsTrigger>
                                            <TabsTrigger value="dropbox">
                                                <FolderOpen className="w-4 h-4 mr-2" />
                                                Dropbox
                                            </TabsTrigger>
                                        </TabsList>

                                        <TabsContent value="upload" className="mt-4">
                                            <div className="space-y-4">
                                                <div className="border-2 border-dashed border-gray-200 rounded-lg p-8 text-center">
                                                    <Input
                                                        type="file"
                                                        accept="video/*"
                                                        onChange={handleVideoUpload}
                                                        disabled={uploading}
                                                        className="hidden"
                                                        id="video-upload"
                                                    />
                                                    <label htmlFor="video-upload" className="cursor-pointer">
                                                        <Video className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                                                        <p className="text-sm text-gray-600 mb-2">
                                                            Click to upload or drag and drop
                                                        </p>
                                                        <p className="text-xs text-gray-500">
                                                            MP4, MOV, AVI up to 2GB
                                                        </p>
                                                    </label>
                                                </div>
                                                {uploading && (
                                                    <div className="flex items-center justify-center gap-2 text-blue-600">
                                                        <Loader2 className="w-4 h-4 animate-spin" />
                                                        Uploading...
                                                    </div>
                                                )}
                                            </div>
                                        </TabsContent>

                                        <TabsContent value="gdrive" className="mt-4">
                                            <GoogleDrivePicker
                                                onFilesUploaded={(videos) => {
                                                    if (videos[0]) handleVideoSelected(videos[0]);
                                                }}
                                            />
                                        </TabsContent>

                                        <TabsContent value="dropbox" className="mt-4">
                                            <DropboxPicker
                                                onVideoSelected={handleVideoSelected}
                                                onFilesUploaded={(videos) => {
                                                    if (videos[0]) handleVideoSelected(videos[0]);
                                                }}
                                            />
                                        </TabsContent>
                                    </Tabs>
                                </CardContent>
                            </Card>
                        )}

                        {/* Video Player */}
                        {videoUrl && (
                            <Card>
                                <CardHeader className="pb-2">
                                    <div className="flex items-center justify-between">
                                        <CardTitle>Video Preview</CardTitle>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => {
                                                setVideoUrl('');
                                                setSelectedVideo(null);
                                                setFullCaptions('');
                                                setClippedCaptions('');
                                                setCaptionsGenerated(false);
                                            }}
                                        >
                                            <X className="w-4 h-4 mr-1" />
                                            Clear
                                        </Button>
                                    </div>
                                </CardHeader>
                                <CardContent className="space-y-4">
                                    <div className="aspect-video bg-black rounded-lg overflow-hidden">
                                        <video
                                            ref={videoRef}
                                            src={videoUrl}
                                            className="w-full h-full"
                                            onLoadedMetadata={handleVideoLoad}
                                            onTimeUpdate={handleTimeUpdate}
                                            onPlay={() => setIsPlaying(true)}
                                            onPause={() => setIsPlaying(false)}
                                        />
                                    </div>

                                    {/* Playback Controls */}
                                    <div className="flex items-center gap-4">
                                        <Button onClick={togglePlayPause} variant="outline" size="sm">
                                            {isPlaying ? (
                                                <Pause className="w-4 h-4" />
                                            ) : (
                                                <Play className="w-4 h-4" />
                                            )}
                                        </Button>
                                        <div className="flex-1">
                                            <Slider
                                                value={[currentTime]}
                                                min={0}
                                                max={videoDuration || 100}
                                                step={0.1}
                                                onValueChange={([val]) => seekToTime(val)}
                                            />
                                        </div>
                                        <span className="text-sm font-mono text-gray-600">
                                            {formatTimeDisplay(currentTime)} / {formatTimeDisplay(videoDuration)}
                                        </span>
                                    </div>

                                    {/* Timecode Controls */}
                                    <div className="border rounded-lg p-4 bg-gray-50 space-y-4">
                                        <h4 className="font-medium flex items-center gap-2">
                                            <Clock className="w-4 h-4" />
                                            Clip Timecodes
                                        </h4>

                                        <div className="grid grid-cols-2 gap-4">
                                            <div className="space-y-2">
                                                <Label>Start Timecode</Label>
                                                <div className="flex gap-2">
                                                    <Input
                                                        value={startTimecode}
                                                        onChange={(e) => handleStartTimecodeChange(e.target.value)}
                                                        placeholder="00:00:00:00"
                                                        className="font-mono"
                                                    />
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={setStartFromCurrent}
                                                        title="Set from current position"
                                                    >
                                                        Set
                                                    </Button>
                                                </div>
                                                <p className="text-xs text-gray-500">
                                                    {startTime.toFixed(2)}s
                                                </p>
                                            </div>

                                            <div className="space-y-2">
                                                <Label>End Timecode</Label>
                                                <div className="flex gap-2">
                                                    <Input
                                                        value={endTimecode}
                                                        onChange={(e) => handleEndTimecodeChange(e.target.value)}
                                                        placeholder="00:00:00:00"
                                                        className="font-mono"
                                                    />
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={setEndFromCurrent}
                                                        title="Set from current position"
                                                    >
                                                        Set
                                                    </Button>
                                                </div>
                                                <p className="text-xs text-gray-500">
                                                    {endTime.toFixed(2)}s
                                                </p>
                                            </div>
                                        </div>

                                        <Alert>
                                            <AlertDescription className="flex items-center justify-between">
                                                <span>Clip Duration: {(endTime - startTime).toFixed(2)} seconds</span>
                                                <div className="flex gap-2">
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => seekToTime(startTime)}
                                                    >
                                                        Go to Start
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => seekToTime(endTime)}
                                                    >
                                                        Go to End
                                                    </Button>
                                                </div>
                                            </AlertDescription>
                                        </Alert>
                                    </div>
                                </CardContent>
                            </Card>
                        )}

                        {/* Captions Section */}
                        {videoUrl && (
                            <Card>
                                <CardHeader>
                                    <CardTitle className="flex items-center gap-2">
                                        <FileText className="w-5 h-5" />
                                        Captions
                                    </CardTitle>
                                    <p className="text-sm text-gray-600">
                                        {captionsGenerated
                                            ? 'Captions will auto-update when you change the timecodes'
                                            : 'Generate captions using AssemblyAI (~30 seconds)'}
                                    </p>
                                </CardHeader>
                                <CardContent className="space-y-4">
                                    <div className="flex gap-2">
                                        <Button
                                            onClick={handleGenerateCaptions}
                                            disabled={generatingCaptions}
                                            className="flex-1"
                                        >
                                            {generatingCaptions ? (
                                                <>
                                                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                                    Generating Captions...
                                                </>
                                            ) : (
                                                <>
                                                    <Sparkles className="w-4 h-4 mr-2" />
                                                    Generate Captions
                                                </>
                                            )}
                                        </Button>
                                        <div className="relative">
                                            <Input
                                                type="file"
                                                accept=".srt,.vtt"
                                                onChange={(e) => {
                                                    const file = e.target.files?.[0];
                                                    if (file) {
                                                        const reader = new FileReader();
                                                        reader.onload = (event) => {
                                                            setFullCaptions(event.target?.result);
                                                            setCaptionsGenerated(true);
                                                            toast.success('Captions loaded!');
                                                        };
                                                        reader.readAsText(file);
                                                    }
                                                }}
                                                className="absolute inset-0 opacity-0 cursor-pointer"
                                            />
                                            <Button variant="outline">
                                                <Upload className="w-4 h-4 mr-2" />
                                                Upload SRT
                                            </Button>
                                        </div>
                                    </div>

                                    {captionsGenerated && (
                                        <Tabs defaultValue="clipped">
                                            <TabsList>
                                                <TabsTrigger value="clipped">
                                                    Clipped Captions ({startTime.toFixed(1)}s - {endTime.toFixed(1)}s)
                                                </TabsTrigger>
                                                <TabsTrigger value="full">
                                                    Full Captions
                                                </TabsTrigger>
                                            </TabsList>

                                            <TabsContent value="clipped">
                                                <Textarea
                                                    value={clippedCaptions}
                                                    onChange={(e) => setClippedCaptions(e.target.value)}
                                                    placeholder="Captions for the selected time range..."
                                                    className="min-h-[200px] font-mono text-sm"
                                                />
                                                <p className="text-xs text-gray-500 mt-2">
                                                    These captions are automatically filtered based on your start/end timecodes
                                                </p>
                                            </TabsContent>

                                            <TabsContent value="full">
                                                <Textarea
                                                    value={fullCaptions}
                                                    onChange={(e) => setFullCaptions(e.target.value)}
                                                    placeholder="Full video captions..."
                                                    className="min-h-[200px] font-mono text-sm"
                                                />
                                            </TabsContent>
                                        </Tabs>
                                    )}
                                </CardContent>
                            </Card>
                        )}
                    </div>

                    {/* Right Column - Metadata */}
                    <div className="space-y-6">
                        {/* Template Settings */}
                        <MetadataTemplateEditor
                            compact={!showTemplateEditor}
                            onTemplateSelect={setActiveTemplates}
                            selectedTemplates={activeTemplates}
                        />

                        {!showTemplateEditor && (
                            <Button
                                variant="outline"
                                size="sm"
                                className="w-full"
                                onClick={() => setShowTemplateEditor(true)}
                            >
                                <Settings className="w-4 h-4 mr-2" />
                                Edit Templates
                            </Button>
                        )}
                        {showTemplateEditor && (
                            <Button
                                variant="outline"
                                size="sm"
                                className="w-full"
                                onClick={() => setShowTemplateEditor(false)}
                            >
                                <X className="w-4 h-4 mr-2" />
                                Close Template Editor
                            </Button>
                        )}

                        {/* Title */}
                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-lg">Title</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <Input
                                    value={title}
                                    onChange={(e) => setTitle(e.target.value)}
                                    placeholder="Enter video title..."
                                    maxLength={100}
                                />
                                <p className="text-xs text-gray-500 mt-1">{title.length}/100 characters</p>
                            </CardContent>
                        </Card>

                        {/* Description */}
                        <Card>
                            <CardHeader className="pb-2">
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-lg">Description</CardTitle>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={generateDescription}
                                        disabled={generatingMetadata.description || (!clippedCaptions && !fullCaptions)}
                                    >
                                        {generatingMetadata.description ? (
                                            <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                            <>
                                                <Sparkles className="w-3 h-3 mr-1" />
                                                Generate
                                            </>
                                        )}
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent>
                                <Textarea
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                    placeholder="Enter video description..."
                                    className="min-h-[150px]"
                                />
                            </CardContent>
                        </Card>

                        {/* Hashtags */}
                        <Card>
                            <CardHeader className="pb-2">
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-lg flex items-center gap-2">
                                        <Hash className="w-4 h-4" />
                                        Hashtags
                                    </CardTitle>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={generateHashtags}
                                        disabled={generatingMetadata.hashtags}
                                    >
                                        {generatingMetadata.hashtags ? (
                                            <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                            <>
                                                <Sparkles className="w-3 h-3 mr-1" />
                                                Generate
                                            </>
                                        )}
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent>
                                <Textarea
                                    value={hashtags}
                                    onChange={(e) => setHashtags(e.target.value)}
                                    placeholder="#hashtag1 #hashtag2 #hashtag3"
                                    className="min-h-[60px]"
                                />
                                <p className="text-xs text-gray-500 mt-1">
                                    {hashtags.split('#').filter(h => h.trim()).length} hashtags
                                </p>
                            </CardContent>
                        </Card>

                        {/* Category Tags */}
                        <Card>
                            <CardHeader className="pb-2">
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-lg flex items-center gap-2">
                                        <Tag className="w-4 h-4" />
                                        Category Tags
                                    </CardTitle>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={generateCategoryTags}
                                        disabled={generatingMetadata.categoryTags || (!clippedCaptions && !fullCaptions)}
                                    >
                                        {generatingMetadata.categoryTags ? (
                                            <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                            <>
                                                <Sparkles className="w-3 h-3 mr-1" />
                                                Generate
                                            </>
                                        )}
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent>
                                <Textarea
                                    value={categoryTags}
                                    onChange={(e) => setCategoryTags(e.target.value)}
                                    placeholder="education, tutorial, technology..."
                                    className="min-h-[60px]"
                                />
                                <div className="flex flex-wrap gap-1 mt-2">
                                    {categoryTags.split(',').filter(t => t.trim()).map((tag, i) => (
                                        <Badge key={i} variant="secondary">{tag.trim()}</Badge>
                                    ))}
                                </div>
                            </CardContent>
                        </Card>

                        {/* Thumbnail */}
                        <Card>
                            <CardHeader className="pb-2">
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-lg flex items-center gap-2">
                                        <ImageIcon className="w-4 h-4" />
                                        Thumbnail
                                    </CardTitle>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={generateThumbnailPromptAndImage}
                                        disabled={generatingThumbnail || !title}
                                    >
                                        {generatingThumbnail ? (
                                            <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                            <>
                                                <Sparkles className="w-3 h-3 mr-1" />
                                                Generate
                                            </>
                                        )}
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                {thumbnailUrl && (
                                    <div className="border rounded-lg overflow-hidden">
                                        <img
                                            src={thumbnailUrl}
                                            alt="Generated thumbnail"
                                            className="w-full"
                                        />
                                    </div>
                                )}

                                <div>
                                    <Label>Thumbnail Prompt</Label>
                                    <Textarea
                                        value={thumbnailPrompt}
                                        onChange={(e) => setThumbnailPrompt(e.target.value)}
                                        placeholder="Describe the thumbnail design..."
                                        className="min-h-[80px] text-sm"
                                    />
                                </div>

                                {thumbnailPrompt && (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={regenerateThumbnail}
                                        disabled={generatingThumbnail}
                                        className="w-full"
                                    >
                                        <RefreshCw className="w-3 h-3 mr-1" />
                                        Regenerate from Prompt
                                    </Button>
                                )}

                                <div className="relative">
                                    <Input
                                        type="file"
                                        accept="image/*"
                                        onChange={async (e) => {
                                            const file = e.target.files?.[0];
                                            if (file) {
                                                try {
                                                    const { file_url } = await base44.integrations.Core.UploadFile({ file });
                                                    setThumbnailUrl(file_url);
                                                    toast.success('Thumbnail uploaded!');
                                                } catch (error) {
                                                    toast.error('Upload failed: ' + error.message);
                                                }
                                            }
                                        }}
                                        className="absolute inset-0 opacity-0 cursor-pointer"
                                    />
                                    <Button variant="outline" size="sm" className="w-full">
                                        <Upload className="w-3 h-3 mr-1" />
                                        Upload Custom Thumbnail
                                    </Button>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Generate All & Save */}
                        <div className="space-y-2">
                            <Button
                                onClick={generateAllMetadata}
                                disabled={(!clippedCaptions && !fullCaptions) || Object.values(generatingMetadata).some(Boolean)}
                                className="w-full"
                                variant="outline"
                            >
                                <Sparkles className="w-4 h-4 mr-2" />
                                Generate All Metadata
                            </Button>

                            <Button
                                onClick={handleSave}
                                disabled={!selectedVideo}
                                className="w-full bg-green-600 hover:bg-green-700"
                                size="lg"
                            >
                                <Save className="w-4 h-4 mr-2" />
                                Save All Changes
                            </Button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
