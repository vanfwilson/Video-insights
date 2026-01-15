import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FolderOpen, Loader2, CheckCircle, XCircle, Link as LinkIcon } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { toast } from 'sonner';

export default function DropboxPicker({ onFilesUploaded, onVideoSelected }) {
    const [dropboxLoaded, setDropboxLoaded] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0 });
    const [uploadResults, setUploadResults] = useState([]);
    const [dropboxUrl, setDropboxUrl] = useState('');
    const [loadingUrl, setLoadingUrl] = useState(false);

    useEffect(() => {
        // Load Dropbox Chooser SDK
        const script = document.createElement('script');
        script.src = 'https://www.dropbox.com/static/api/2/dropins.js';
        script.id = 'dropboxjs';
        script.setAttribute('data-app-key', 'YOUR_DROPBOX_APP_KEY'); // Replace with actual app key
        script.onload = () => {
            setDropboxLoaded(true);
        };
        script.onerror = () => {
            console.log('Dropbox SDK failed to load, URL mode available');
            setDropboxLoaded(false);
        };
        document.body.appendChild(script);

        return () => {
            const existingScript = document.getElementById('dropboxjs');
            if (existingScript) {
                document.body.removeChild(existingScript);
            }
        };
    }, []);

    const handleOpenDropbox = () => {
        if (!window.Dropbox) {
            toast.error('Dropbox SDK not loaded. Please use URL import instead.');
            return;
        }

        try {
            window.Dropbox.choose({
                success: handleDropboxFiles,
                linkType: 'direct',
                multiselect: true,
                extensions: ['video'],
                folderselect: false
            });
        } catch (error) {
            toast.error('Failed to open Dropbox picker: ' + error.message);
        }
    };

    const handleDropboxFiles = async (files) => {
        if (!files || files.length === 0) return;

        setUploading(true);
        setUploadProgress({ current: 0, total: files.length });
        setUploadResults([]);

        const results = [];

        for (let i = 0; i < files.length; i++) {
            const file = files[i];

            try {
                setUploadProgress({ current: i + 1, total: files.length });
                toast.info(`Processing ${file.name}...`);

                // Download from Dropbox direct link and upload to storage
                const response = await fetch(file.link);
                const blob = await response.blob();
                const videoFile = new File([blob], file.name, { type: 'video/mp4' });

                const { file_url } = await base44.integrations.Core.UploadFile({ file: videoFile });

                // Create video entity
                const video = await base44.entities.Video.create({
                    title: file.name.replace(/\.[^/.]+$/, ''),
                    file_url,
                    source: 'dropbox',
                    source_url: file.link,
                    status: 'draft'
                });

                results.push({
                    name: file.name,
                    success: true,
                    video
                });
            } catch (error) {
                console.error(`Failed to upload ${file.name}:`, error);
                toast.error(`Failed: ${file.name} - ${error.message}`);
                results.push({
                    name: file.name,
                    success: false,
                    error: error.message
                });
            }
        }

        setUploadResults(results);
        setUploading(false);

        const successCount = results.filter(r => r.success).length;
        if (successCount > 0) {
            toast.success(`${successCount} video(s) imported from Dropbox!`);
            onFilesUploaded?.(results.filter(r => r.success).map(r => r.video));
        }
        if (successCount < results.length) {
            toast.error(`${results.length - successCount} video(s) failed to import`);
        }
    };

    const handleUrlImport = async () => {
        if (!dropboxUrl) {
            toast.error('Please enter a Dropbox URL');
            return;
        }

        // Convert Dropbox share URL to direct download URL
        let directUrl = dropboxUrl;
        if (dropboxUrl.includes('dropbox.com')) {
            directUrl = dropboxUrl.replace('www.dropbox.com', 'dl.dropboxusercontent.com')
                                   .replace('?dl=0', '')
                                   .replace('?dl=1', '');
            if (!directUrl.includes('dl.dropboxusercontent.com')) {
                directUrl = dropboxUrl.replace('?dl=0', '?dl=1');
            }
        }

        setLoadingUrl(true);
        try {
            toast.info('Importing video from Dropbox URL...');

            // Extract filename from URL
            const urlParts = new URL(dropboxUrl);
            const pathParts = urlParts.pathname.split('/');
            const fileName = decodeURIComponent(pathParts[pathParts.length - 1]) || 'video.mp4';

            // Download and upload
            const response = await fetch(directUrl);
            if (!response.ok) {
                throw new Error('Failed to download from Dropbox');
            }

            const blob = await response.blob();
            const videoFile = new File([blob], fileName, { type: 'video/mp4' });

            const { file_url } = await base44.integrations.Core.UploadFile({ file: videoFile });

            // Create video entity
            const video = await base44.entities.Video.create({
                title: fileName.replace(/\.[^/.]+$/, ''),
                file_url,
                source: 'dropbox',
                source_url: dropboxUrl,
                status: 'draft'
            });

            toast.success('Video imported from Dropbox!');
            setDropboxUrl('');
            onVideoSelected?.(video);
            onFilesUploaded?.([video]);

        } catch (error) {
            toast.error('Failed to import from URL: ' + error.message);
        } finally {
            setLoadingUrl(false);
        }
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <svg className="w-5 h-5" viewBox="0 0 43 40" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path d="M12.5 0L0 8.1L12.5 16.2L25 8.1L12.5 0Z" fill="#0061FF"/>
                        <path d="M0 24.3L12.5 32.4L25 24.3L12.5 16.2L0 24.3Z" fill="#0061FF"/>
                        <path d="M25 24.3L37.5 32.4L50 24.3L37.5 16.2L25 24.3Z" fill="#0061FF"/>
                        <path d="M37.5 0L25 8.1L37.5 16.2L50 8.1L37.5 0Z" fill="#0061FF"/>
                        <path d="M12.5 35L25 26.9L37.5 35L25 43.1L12.5 35Z" fill="#0061FF"/>
                    </svg>
                    Import from Dropbox
                </CardTitle>
                <p className="text-sm text-gray-600">
                    Select videos from your Dropbox or paste a share link
                </p>
            </CardHeader>
            <CardContent className="space-y-4">
                {/* Dropbox Picker Button */}
                <Button
                    onClick={handleOpenDropbox}
                    disabled={uploading}
                    className="w-full bg-[#0061FF] hover:bg-[#0052D4]"
                    size="lg"
                >
                    {uploading ? (
                        <>
                            <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                            Importing {uploadProgress.current}/{uploadProgress.total}...
                        </>
                    ) : (
                        <>
                            <FolderOpen className="w-5 h-5 mr-2" />
                            Choose from Dropbox
                        </>
                    )}
                </Button>

                <div className="relative">
                    <div className="absolute inset-0 flex items-center">
                        <span className="w-full border-t" />
                    </div>
                    <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-white px-2 text-gray-500">Or paste URL</span>
                    </div>
                </div>

                {/* URL Import */}
                <div className="space-y-2">
                    <Label htmlFor="dropbox-url">Dropbox Share URL</Label>
                    <div className="flex gap-2">
                        <Input
                            id="dropbox-url"
                            value={dropboxUrl}
                            onChange={(e) => setDropboxUrl(e.target.value)}
                            placeholder="https://www.dropbox.com/s/..."
                            disabled={loadingUrl}
                        />
                        <Button
                            onClick={handleUrlImport}
                            disabled={loadingUrl || !dropboxUrl}
                            variant="outline"
                        >
                            {loadingUrl ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                                <LinkIcon className="w-4 h-4" />
                            )}
                        </Button>
                    </div>
                    <p className="text-xs text-gray-500">
                        Paste a Dropbox share link to import the video
                    </p>
                </div>

                {uploading && (
                    <div className="space-y-2">
                        <Progress value={(uploadProgress.current / uploadProgress.total) * 100} />
                        <p className="text-sm text-center text-gray-600">
                            Importing {uploadProgress.current} of {uploadProgress.total} files...
                        </p>
                    </div>
                )}

                {uploadResults.length > 0 && (
                    <div className="space-y-2">
                        <h4 className="font-semibold text-sm">Import Results:</h4>
                        <div className="max-h-60 overflow-y-auto space-y-2">
                            {uploadResults.map((result, idx) => (
                                <Alert
                                    key={idx}
                                    variant={result.success ? 'default' : 'destructive'}
                                    className="py-2"
                                >
                                    <AlertDescription className="flex items-center gap-2">
                                        {result.success ? (
                                            <CheckCircle className="w-4 h-4 text-green-600" />
                                        ) : (
                                            <XCircle className="w-4 h-4 text-red-600" />
                                        )}
                                        <span className="flex-1">{result.name}</span>
                                        {!result.success && (
                                            <span className="text-xs text-red-600">{result.error}</span>
                                        )}
                                    </AlertDescription>
                                </Alert>
                            ))}
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
