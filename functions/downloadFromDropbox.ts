import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';

Deno.serve(async (req) => {
    try {
        const base44 = createClientFromRequest(req);
        const user = await base44.auth.me();

        if (!user) {
            return Response.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { dropboxUrl, fileName } = await req.json();

        if (!dropboxUrl) {
            return Response.json({ error: 'dropboxUrl is required' }, { status: 400 });
        }

        // Convert Dropbox share URL to direct download URL
        let directUrl = dropboxUrl;
        if (dropboxUrl.includes('dropbox.com')) {
            directUrl = dropboxUrl
                .replace('www.dropbox.com', 'dl.dropboxusercontent.com')
                .replace('?dl=0', '')
                .replace('?dl=1', '');

            // If still not a direct download URL, try adding dl=1
            if (!directUrl.includes('dl.dropboxusercontent.com')) {
                directUrl = dropboxUrl.replace('?dl=0', '?dl=1');
            }
        }

        // Download the file from Dropbox
        const response = await fetch(directUrl);

        if (!response.ok) {
            throw new Error(`Failed to download from Dropbox: ${response.status} ${response.statusText}`);
        }

        const blob = await response.blob();

        // Get content type
        const contentType = response.headers.get('content-type') || 'video/mp4';

        // Determine file name
        let finalFileName = fileName;
        if (!finalFileName) {
            const contentDisposition = response.headers.get('content-disposition');
            if (contentDisposition) {
                const match = contentDisposition.match(/filename="?(.+?)"?$/);
                if (match) {
                    finalFileName = match[1];
                }
            }
            if (!finalFileName) {
                // Try to extract from URL
                const urlParts = new URL(dropboxUrl).pathname.split('/');
                finalFileName = decodeURIComponent(urlParts[urlParts.length - 1]) || 'video.mp4';
            }
        }

        // Upload to Base44 storage
        const formData = new FormData();
        const file = new File([blob], finalFileName, { type: contentType });
        formData.append('file', file);

        const uploadResult = await base44.integrations.Core.UploadFile({ file });

        return Response.json({
            success: true,
            file_url: uploadResult.file_url,
            file_name: finalFileName,
            content_type: contentType,
            size: blob.size
        });

    } catch (error) {
        console.error('Dropbox download error:', error);
        return Response.json({
            error: error.message,
            success: false
        }, { status: 500 });
    }
});
