import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
    Save,
    Trash2,
    Plus,
    Copy,
    Check,
    FileText,
    Tag,
    Image as ImageIcon,
    Settings
} from 'lucide-react';
import { toast } from 'sonner';

const DEFAULT_TEMPLATES = {
    description: {
        name: 'Default Description',
        prompt: `Generate a compelling video description based on these captions:
{captions}

Include:
- Brief overview (2-3 sentences)
- Key takeaways (3-5 bullet points)
- Call to action
- Relevant hashtags (5-7)

Make it professional and engaging.`,
        variables: ['captions', 'title', 'category']
    },
    hashtags: {
        name: 'Default Hashtags',
        prompt: `Generate 5-7 relevant hashtags for a video about:
Title: {title}
Category: {category}
Content Summary: {captions}

Format: #hashtag1 #hashtag2 #hashtag3`,
        variables: ['title', 'category', 'captions']
    },
    thumbnail: {
        name: 'Default Thumbnail',
        prompt: `Generate a professional YouTube thumbnail design prompt for:
Title: {title}
Theme: {category}

Requirements:
- 1280x720px resolution
- High contrast colors
- Bold, readable text overlay
- Eye-catching visual elements
- Professional style`,
        variables: ['title', 'category']
    },
    categoryTags: {
        name: 'Default Category Tags',
        prompt: `Based on this video content, suggest 5-10 relevant category/subject tags:
{captions}

Provide tags in comma-separated format. Focus on topics, themes, and searchable keywords.`,
        variables: ['captions']
    }
};

const TEMPLATE_TYPES = [
    { value: 'description', label: 'Description', icon: FileText },
    { value: 'hashtags', label: 'Hashtags', icon: Tag },
    { value: 'thumbnail', label: 'Thumbnail', icon: ImageIcon },
    { value: 'categoryTags', label: 'Category Tags', icon: Tag }
];

export default function MetadataTemplateEditor({
    onTemplateSelect,
    selectedTemplates = {},
    compact = false
}) {
    const [templates, setTemplates] = useState(() => {
        const saved = localStorage.getItem('metadataTemplates');
        return saved ? JSON.parse(saved) : DEFAULT_TEMPLATES;
    });
    const [editingType, setEditingType] = useState(null);
    const [editingTemplate, setEditingTemplate] = useState({ name: '', prompt: '' });
    const [activeTemplates, setActiveTemplates] = useState(selectedTemplates);

    useEffect(() => {
        localStorage.setItem('metadataTemplates', JSON.stringify(templates));
    }, [templates]);

    const handleSaveTemplate = (type) => {
        if (!editingTemplate.name || !editingTemplate.prompt) {
            toast.error('Please fill in template name and prompt');
            return;
        }

        setTemplates(prev => ({
            ...prev,
            [type]: {
                ...editingTemplate,
                variables: extractVariables(editingTemplate.prompt)
            }
        }));

        setEditingType(null);
        setEditingTemplate({ name: '', prompt: '' });
        toast.success('Template saved!');
    };

    const extractVariables = (prompt) => {
        const matches = prompt.match(/\{(\w+)\}/g) || [];
        return [...new Set(matches.map(m => m.slice(1, -1)))];
    };

    const handleSelectTemplate = (type) => {
        const newActive = { ...activeTemplates, [type]: templates[type] };
        setActiveTemplates(newActive);
        onTemplateSelect?.(newActive);
        toast.success(`${type} template selected`);
    };

    const handleResetToDefault = (type) => {
        setTemplates(prev => ({
            ...prev,
            [type]: DEFAULT_TEMPLATES[type]
        }));
        toast.success('Template reset to default');
    };

    if (compact) {
        return (
            <Card>
                <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                        <Settings className="w-4 h-4" />
                        Metadata Templates
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                        {TEMPLATE_TYPES.map(({ value, label, icon: Icon }) => (
                            <Badge
                                key={value}
                                variant={activeTemplates[value] ? 'default' : 'outline'}
                                className="cursor-pointer"
                                onClick={() => handleSelectTemplate(value)}
                            >
                                <Icon className="w-3 h-3 mr-1" />
                                {label}
                                {activeTemplates[value] && <Check className="w-3 h-3 ml-1" />}
                            </Badge>
                        ))}
                    </div>
                    <p className="text-xs text-gray-500">
                        Click to activate templates for AI generation
                    </p>
                </CardContent>
            </Card>
        );
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <Settings className="w-5 h-5" />
                    Metadata Templates
                </CardTitle>
                <p className="text-sm text-gray-600">
                    Customize AI prompts for generating metadata. Use {'{captions}'}, {'{title}'}, {'{category}'} as variables.
                </p>
            </CardHeader>
            <CardContent className="space-y-4">
                {TEMPLATE_TYPES.map(({ value: type, label, icon: Icon }) => (
                    <div key={type} className="border rounded-lg p-4 space-y-3">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <Icon className="w-4 h-4 text-gray-600" />
                                <span className="font-medium">{label} Template</span>
                                {activeTemplates[type] && (
                                    <Badge variant="secondary" className="text-xs">Active</Badge>
                                )}
                            </div>
                            <div className="flex gap-2">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                        setEditingType(type);
                                        setEditingTemplate(templates[type] || { name: '', prompt: '' });
                                    }}
                                >
                                    Edit
                                </Button>
                                <Button
                                    size="sm"
                                    variant={activeTemplates[type] ? 'default' : 'outline'}
                                    onClick={() => handleSelectTemplate(type)}
                                >
                                    {activeTemplates[type] ? <Check className="w-3 h-3" /> : 'Use'}
                                </Button>
                            </div>
                        </div>

                        {editingType === type ? (
                            <div className="space-y-3 border-t pt-3">
                                <div>
                                    <Label>Template Name</Label>
                                    <Input
                                        value={editingTemplate.name}
                                        onChange={(e) => setEditingTemplate(prev => ({
                                            ...prev,
                                            name: e.target.value
                                        }))}
                                        placeholder="My Custom Template"
                                    />
                                </div>
                                <div>
                                    <Label>Prompt Template</Label>
                                    <Textarea
                                        value={editingTemplate.prompt}
                                        onChange={(e) => setEditingTemplate(prev => ({
                                            ...prev,
                                            prompt: e.target.value
                                        }))}
                                        placeholder="Enter your prompt template..."
                                        className="min-h-[150px] font-mono text-sm"
                                    />
                                </div>
                                <Alert>
                                    <AlertDescription className="text-xs">
                                        <strong>Available variables:</strong> {'{captions}'}, {'{title}'}, {'{category}'}, {'{duration}'}, {'{startTime}'}, {'{endTime}'}
                                    </AlertDescription>
                                </Alert>
                                <div className="flex gap-2">
                                    <Button onClick={() => handleSaveTemplate(type)} size="sm">
                                        <Save className="w-3 h-3 mr-1" />
                                        Save
                                    </Button>
                                    <Button
                                        onClick={() => handleResetToDefault(type)}
                                        size="sm"
                                        variant="outline"
                                    >
                                        Reset to Default
                                    </Button>
                                    <Button
                                        onClick={() => {
                                            setEditingType(null);
                                            setEditingTemplate({ name: '', prompt: '' });
                                        }}
                                        size="sm"
                                        variant="ghost"
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <div className="text-sm text-gray-600">
                                <p className="font-medium">{templates[type]?.name || 'No template'}</p>
                                <p className="text-xs truncate">{templates[type]?.prompt?.slice(0, 100)}...</p>
                            </div>
                        )}
                    </div>
                ))}
            </CardContent>
        </Card>
    );
}

// Helper function to apply template with variables
export function applyTemplate(template, variables = {}) {
    if (!template?.prompt) return '';

    let prompt = template.prompt;
    Object.entries(variables).forEach(([key, value]) => {
        prompt = prompt.replace(new RegExp(`\\{${key}\\}`, 'g'), value || '');
    });

    return prompt;
}
