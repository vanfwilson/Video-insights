import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useLocation } from "wouter";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ArrowLeft, Plus, Trash2, Users, Tv, Loader2, Pencil, Save, X, Building2, Globe } from "lucide-react";
import type { User, YoutubeChannel, Company, UserSocialAccount, SocialPlatform } from "@shared/models/auth";

type UserWithChannels = User & { channels: YoutubeChannel[]; defaultChannelId?: string | null };

// Social platform options
const SOCIAL_PLATFORMS: { value: SocialPlatform; label: string; required?: boolean }[] = [
  { value: "youtube", label: "YouTube", required: true },
  { value: "facebook", label: "Facebook" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "x", label: "X (Twitter)" },
  { value: "instagram", label: "Instagram" },
  { value: "vimeo", label: "Vimeo" },
  { value: "tiktok", label: "TikTok" },
];

export default function Admin() {
  const { user, isLoading: authLoading } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  
  const [newChannelId, setNewChannelId] = useState("");
  const [newChannelName, setNewChannelName] = useState("");
  
  // Dialog state - unified for both add and edit
  const [userDialogOpen, setUserDialogOpen] = useState(false);
  const [userDialogMode, setUserDialogMode] = useState<"add" | "edit">("add");
  const [userDialogUserId, setUserDialogUserId] = useState<string | null>(null);
  const [userForm, setUserForm] = useState({
    email: "",
    firstName: "",
    lastName: "",
    role: "search" as string,
    defaultChannelId: "" as string,
    notes: "" as string,
    channelIds: [] as string[],
  });
  
  const [deleteConfirmUser, setDeleteConfirmUser] = useState<UserWithChannels | null>(null);
  
  // Inline notes editing state
  const [editingNotesUserId, setEditingNotesUserId] = useState<string | null>(null);
  const [editingNotesValue, setEditingNotesValue] = useState("");

  // Company dialog state
  const [companyDialogOpen, setCompanyDialogOpen] = useState(false);
  const [companyDialogMode, setCompanyDialogMode] = useState<"add" | "edit">("add");
  const [companyDialogId, setCompanyDialogId] = useState<number | null>(null);
  const [companyForm, setCompanyForm] = useState({
    name: "",
    industry: "",
    description: "",
    address: "",
    city: "",
    state: "",
    zipCode: "",
    phone: "",
    email: "",
    website: "",
  });
  const [deleteConfirmCompany, setDeleteConfirmCompany] = useState<Company | null>(null);

  // Social account dialog state
  const [socialDialogOpen, setSocialDialogOpen] = useState(false);
  const [socialDialogMode, setSocialDialogMode] = useState<"add" | "edit">("add");
  const [socialDialogId, setSocialDialogId] = useState<number | null>(null);
  const [socialForm, setSocialForm] = useState({
    userId: "",
    platforms: ["youtube"] as SocialPlatform[],
    accountName: "",
    accountEmail: "",
    channelId: "",
  });
  const [deleteConfirmSocial, setDeleteConfirmSocial] = useState<UserSocialAccount | null>(null);

  const isSuperadmin = user?.role === "superadmin";

  const { data: users = [], isLoading: usersLoading } = useQuery<UserWithChannels[]>({
    queryKey: ["/api/admin/users"],
    enabled: isSuperadmin,
  });

  const { data: channels = [], isLoading: channelsLoading } = useQuery<YoutubeChannel[]>({
    queryKey: ["/api/admin/channels"],
    enabled: isSuperadmin,
  });

  const { data: companies = [], isLoading: companiesLoading } = useQuery<Company[]>({
    queryKey: ["/api/admin/companies"],
    enabled: isSuperadmin,
  });

  const { data: socialAccounts = [], isLoading: socialAccountsLoading } = useQuery<UserSocialAccount[]>({
    queryKey: ["/api/admin/social-accounts"],
    enabled: isSuperadmin,
  });

  const updateRoleMutation = useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: string }) => {
      return apiRequest("PATCH", `/api/admin/users/${userId}/role`, { role });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Role updated successfully" });
    },
    onError: () => {
      toast({ title: "Failed to update role", variant: "destructive" });
    },
  });

  const createUserMutation = useMutation({
    mutationFn: async (data: { email: string; firstName?: string; lastName?: string; role: string; defaultChannelId?: string | null; notes?: string | null; channelIds?: string[] }) => {
      return apiRequest("POST", "/api/admin/users", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      closeUserDialog();
      toast({ title: "User created successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to create user", variant: "destructive" });
    },
  });

  const updateUserMutation = useMutation({
    mutationFn: async ({ userId, updates }: { userId: string; updates: any }) => {
      return apiRequest("PATCH", `/api/admin/users/${userId}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      closeUserDialog();
      toast({ title: "User updated successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to update user", variant: "destructive" });
    },
  });
  
  const updateNotesMutation = useMutation({
    mutationFn: async ({ userId, notes }: { userId: string; notes: string }) => {
      return apiRequest("PATCH", `/api/admin/users/${userId}`, { notes });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setEditingNotesUserId(null);
      toast({ title: "Notes saved" });
    },
    onError: () => {
      toast({ title: "Failed to save notes", variant: "destructive" });
    },
  });

  const createChannelMutation = useMutation({
    mutationFn: async (data: { id: string; name: string }) => {
      return apiRequest("POST", "/api/admin/channels", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/channels"] });
      setNewChannelId("");
      setNewChannelName("");
      toast({ title: "Channel added successfully" });
    },
    onError: () => {
      toast({ title: "Failed to add channel", variant: "destructive" });
    },
  });

  const deleteChannelMutation = useMutation({
    mutationFn: async (channelId: string) => {
      return apiRequest("DELETE", `/api/admin/channels/${channelId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/channels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Channel deleted" });
    },
    onError: () => {
      toast({ title: "Failed to delete channel", variant: "destructive" });
    },
  });

  const assignChannelMutation = useMutation({
    mutationFn: async ({ userId, channelId }: { userId: string; channelId: string }) => {
      return apiRequest("POST", `/api/admin/users/${userId}/channels`, { channelId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Channel assigned" });
    },
    onError: () => {
      toast({ title: "Failed to assign channel", variant: "destructive" });
    },
  });

  const removeChannelMutation = useMutation({
    mutationFn: async ({ userId, channelId }: { userId: string; channelId: string }) => {
      return apiRequest("DELETE", `/api/admin/users/${userId}/channels/${channelId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Channel removed" });
    },
    onError: () => {
      toast({ title: "Failed to remove channel", variant: "destructive" });
    },
  });
  
  const updateDefaultChannelMutation = useMutation({
    mutationFn: async ({ userId, channelId }: { userId: string; channelId: string | null }) => {
      return apiRequest("PATCH", `/api/admin/users/${userId}/default-channel`, { channelId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      toast({ title: "Default channel updated" });
    },
    onError: () => {
      toast({ title: "Failed to update default channel", variant: "destructive" });
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: async (userId: string) => {
      return apiRequest("DELETE", `/api/admin/users/${userId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      setDeleteConfirmUser(null);
      toast({ title: "User deleted successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to delete user", variant: "destructive" });
    },
  });

  // Company mutations
  const createCompanyMutation = useMutation({
    mutationFn: async (data: Partial<Company>) => {
      return apiRequest("POST", "/api/admin/companies", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      closeCompanyDialog();
      toast({ title: "Company created successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to create company", variant: "destructive" });
    },
  });

  const updateCompanyMutation = useMutation({
    mutationFn: async ({ id, updates }: { id: number; updates: Partial<Company> }) => {
      return apiRequest("PATCH", `/api/admin/companies/${id}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      closeCompanyDialog();
      toast({ title: "Company updated successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to update company", variant: "destructive" });
    },
  });

  const deleteCompanyMutation = useMutation({
    mutationFn: async (id: number) => {
      return apiRequest("DELETE", `/api/admin/companies/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
      setDeleteConfirmCompany(null);
      toast({ title: "Company deleted" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to delete company", variant: "destructive" });
    },
  });

  // Social account mutations
  const createSocialAccountMutation = useMutation({
    mutationFn: async (data: Partial<UserSocialAccount>) => {
      return apiRequest("POST", "/api/admin/social-accounts", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/social-accounts"] });
      closeSocialDialog();
      toast({ title: "Social account created successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to create social account", variant: "destructive" });
    },
  });

  const updateSocialAccountMutation = useMutation({
    mutationFn: async ({ id, updates }: { id: number; updates: Partial<UserSocialAccount> }) => {
      return apiRequest("PATCH", `/api/admin/social-accounts/${id}`, updates);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/social-accounts"] });
      closeSocialDialog();
      toast({ title: "Social account updated successfully" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to update social account", variant: "destructive" });
    },
  });

  const deleteSocialAccountMutation = useMutation({
    mutationFn: async (id: number) => {
      return apiRequest("DELETE", `/api/admin/social-accounts/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/social-accounts"] });
      setDeleteConfirmSocial(null);
      toast({ title: "Social account deleted" });
    },
    onError: (error: any) => {
      toast({ title: error.message || "Failed to delete social account", variant: "destructive" });
    },
  });

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin" />
      </div>
    );
  }

  if (!isSuperadmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <Card className="max-w-md">
          <CardContent className="p-8 text-center">
            <h2 className="text-2xl font-bold text-slate-900 mb-2">Access Denied</h2>
            <p className="text-slate-500 mb-4">Only the superadmin can access user management.</p>
            <Button onClick={() => setLocation("/")} data-testid="button-go-home">
              Go Home
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const handleAddChannel = () => {
    if (newChannelId && newChannelName) {
      createChannelMutation.mutate({ id: newChannelId, name: newChannelName });
    }
  };

  const openAddUserDialog = () => {
    setUserDialogMode("add");
    setUserDialogUserId(null);
    setUserForm({
      email: "",
      firstName: "",
      lastName: "",
      role: "search",
      defaultChannelId: "__none__",
      notes: "",
      channelIds: [],
    });
    setUserDialogOpen(true);
  };
  
  const openEditUserDialog = (u: UserWithChannels) => {
    setUserDialogMode("edit");
    setUserDialogUserId(u.id);
    setUserForm({
      email: u.email || "",
      firstName: u.firstName || "",
      lastName: u.lastName || "",
      role: u.role || "search",
      defaultChannelId: u.defaultChannelId || "__none__",
      notes: u.notes || "",
      channelIds: u.channels.map(ch => ch.id),
    });
    setUserDialogOpen(true);
  };
  
  const closeUserDialog = () => {
    setUserDialogOpen(false);
    setUserDialogUserId(null);
  };
  
  const handleSaveUser = () => {
    if (!userForm.email || !userForm.role) return;
    
    const effectiveDefaultChannelId = userForm.defaultChannelId === "__none__" ? null : (userForm.defaultChannelId || null);
    
    if (userDialogMode === "add") {
      createUserMutation.mutate({
        email: userForm.email,
        firstName: userForm.firstName || undefined,
        lastName: userForm.lastName || undefined,
        role: userForm.role,
        defaultChannelId: effectiveDefaultChannelId,
        notes: userForm.notes || null,
        channelIds: userForm.channelIds,
      });
    } else if (userDialogUserId) {
      updateUserMutation.mutate({
        userId: userDialogUserId,
        updates: {
          email: userForm.email,
          firstName: userForm.firstName || undefined,
          lastName: userForm.lastName || undefined,
          role: userForm.role,
          defaultChannelId: effectiveDefaultChannelId,
          notes: userForm.notes || null,
          channelIds: userForm.channelIds,
        },
      });
    }
  };
  
  const toggleChannelSelection = (channelId: string) => {
    setUserForm(prev => ({
      ...prev,
      channelIds: prev.channelIds.includes(channelId)
        ? prev.channelIds.filter(id => id !== channelId)
        : [...prev.channelIds, channelId],
    }));
  };

  const getChannelName = (channelId: string) => {
    const channel = channels.find(c => c.id === channelId);
    return channel?.name || channelId;
  };

  // Company dialog helpers
  const openAddCompanyDialog = () => {
    setCompanyDialogMode("add");
    setCompanyDialogId(null);
    setCompanyForm({
      name: "",
      industry: "",
      description: "",
      address: "",
      city: "",
      state: "",
      zipCode: "",
      phone: "",
      email: "",
      website: "",
    });
    setCompanyDialogOpen(true);
  };

  const openEditCompanyDialog = (c: Company) => {
    setCompanyDialogMode("edit");
    setCompanyDialogId(c.id);
    setCompanyForm({
      name: c.name || "",
      industry: c.industry || "",
      description: c.description || "",
      address: c.address || "",
      city: c.city || "",
      state: c.state || "",
      zipCode: c.zipCode || "",
      phone: c.phone || "",
      email: c.email || "",
      website: c.website || "",
    });
    setCompanyDialogOpen(true);
  };

  const closeCompanyDialog = () => {
    setCompanyDialogOpen(false);
    setCompanyDialogId(null);
  };

  const handleSaveCompany = () => {
    if (!companyForm.name) return;
    if (companyDialogMode === "add") {
      createCompanyMutation.mutate(companyForm);
    } else if (companyDialogId) {
      updateCompanyMutation.mutate({ id: companyDialogId, updates: companyForm });
    }
  };

  // Social account dialog helpers
  const openAddSocialDialog = () => {
    setSocialDialogMode("add");
    setSocialDialogId(null);
    setSocialForm({
      userId: "",
      platforms: ["youtube"], // YouTube is required by default
      accountName: "",
      accountEmail: "",
      channelId: "",
    });
    setSocialDialogOpen(true);
  };

  const openEditSocialDialog = (s: UserSocialAccount) => {
    setSocialDialogMode("edit");
    setSocialDialogId(s.id);
    setSocialForm({
      userId: s.userId || "",
      platforms: [s.platform as SocialPlatform],
      accountName: s.accountName || "",
      accountEmail: s.accountEmail || "",
      channelId: s.channelId || "",
    });
    setSocialDialogOpen(true);
  };

  const closeSocialDialog = () => {
    setSocialDialogOpen(false);
    setSocialDialogId(null);
  };

  const handleSaveSocial = () => {
    if (!socialForm.userId || socialForm.platforms.length === 0) return;
    // Create one account per platform
    if (socialDialogMode === "add") {
      for (const platform of socialForm.platforms) {
        createSocialAccountMutation.mutate({
          userId: socialForm.userId,
          platform,
          accountName: socialForm.accountName || undefined,
          accountEmail: socialForm.accountEmail || undefined,
          channelId: socialForm.channelId || undefined,
        });
      }
    } else if (socialDialogId) {
      updateSocialAccountMutation.mutate({
        id: socialDialogId,
        updates: {
          accountName: socialForm.accountName || undefined,
          accountEmail: socialForm.accountEmail || undefined,
          channelId: socialForm.channelId || undefined,
        },
      });
    }
  };

  const togglePlatformSelection = (platform: SocialPlatform) => {
    // YouTube is required and cannot be deselected
    if (platform === "youtube") return;
    setSocialForm(prev => ({
      ...prev,
      platforms: prev.platforms.includes(platform)
        ? prev.platforms.filter(p => p !== platform)
        : [...prev.platforms, platform],
    }));
  };

  const getUserName = (userId: string) => {
    const u = users.find(u => u.id === userId);
    return u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email : userId;
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setLocation("/")}
              data-testid="button-back"
            >
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <h1 className="text-xl font-bold text-slate-900">Admin Panel</h1>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-8 space-y-8">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Tv className="w-5 h-5 text-slate-600" />
              <CardTitle>YouTube Channels</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-4 pb-4 border-b">
              <div className="space-y-2">
                <Label htmlFor="channel-id">Channel ID</Label>
                <Input
                  id="channel-id"
                  placeholder="UCa586yWZn..."
                  value={newChannelId}
                  onChange={(e) => setNewChannelId(e.target.value)}
                  className="w-56"
                  data-testid="input-channel-id"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="channel-name">Channel Name</Label>
                <Input
                  id="channel-name"
                  placeholder="My Channel"
                  value={newChannelName}
                  onChange={(e) => setNewChannelName(e.target.value)}
                  className="w-56"
                  data-testid="input-channel-name"
                />
              </div>
              <Button
                onClick={handleAddChannel}
                disabled={!newChannelId || !newChannelName || createChannelMutation.isPending}
                data-testid="button-add-channel"
              >
                <Plus className="w-4 h-4 mr-2" />
                Add Channel
              </Button>
            </div>

            {channelsLoading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
            ) : channels.length === 0 ? (
              <p className="text-slate-500 text-center py-4">No channels configured yet.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {channels.map((channel) => (
                  <Badge
                    key={channel.id}
                    variant="secondary"
                    className="flex items-center gap-2 py-1.5 px-3"
                  >
                    <span data-testid={`text-channel-${channel.id}`}>{channel.name}</span>
                    <button
                      onClick={() => deleteChannelMutation.mutate(channel.id)}
                      className="text-slate-500 hover:text-red-500 transition-colors"
                      data-testid={`button-delete-channel-${channel.id}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Users className="w-5 h-5 text-slate-600" />
              <CardTitle>Users & Channel Assignments</CardTitle>
            </div>
            <div className="flex items-center gap-2">
              <Button onClick={openAddUserDialog} data-testid="button-add-user">
                <Plus className="w-4 h-4 mr-2" />
                Add User
              </Button>
              <Button variant="outline" onClick={openAddCompanyDialog} data-testid="button-add-company-header">
                <Building2 className="w-4 h-4 mr-2" />
                Add Company
              </Button>
              <Button variant="outline" onClick={openAddSocialDialog} data-testid="button-add-social-header">
                <Globe className="w-4 h-4 mr-2" />
                Add Social Channel
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {usersLoading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
            ) : users.length === 0 ? (
              <p className="text-slate-500 text-center py-4">No users found.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Default Channel</TableHead>
                    <TableHead>Assigned Channels</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((u) => (
                    <TableRow key={u.id} data-testid={`row-user-${u.id}`}>
                      <TableCell className="font-medium">
                        {u.firstName} {u.lastName}
                      </TableCell>
                      <TableCell className="text-slate-500">{u.email}</TableCell>
                      <TableCell>
                        <Badge variant="outline" data-testid={`badge-role-${u.id}`}>
                          {u.role || "search"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {u.role === "creative" && u.defaultChannelId ? (
                          <Badge variant="secondary" data-testid={`badge-default-channel-${u.id}`}>
                            {getChannelName(u.defaultChannelId)}
                          </Badge>
                        ) : u.role === "creative" ? (
                          <span className="text-slate-400 text-sm">Not set</span>
                        ) : (
                          <span className="text-slate-400 text-sm">N/A</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {u.channels.map((ch) => (
                            <Badge
                              key={ch.id}
                              variant="outline"
                              data-testid={`badge-channel-${u.id}-${ch.id}`}
                            >
                              {ch.name}
                            </Badge>
                          ))}
                          {u.channels.length === 0 && (
                            <span className="text-slate-400 text-sm">None</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        {editingNotesUserId === u.id ? (
                          <div className="flex items-center gap-1">
                            <Textarea
                              value={editingNotesValue}
                              onChange={(e) => setEditingNotesValue(e.target.value)}
                              className="min-w-[150px] text-sm"
                              rows={2}
                              data-testid={`textarea-notes-${u.id}`}
                            />
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => updateNotesMutation.mutate({ userId: u.id, notes: editingNotesValue })}
                              disabled={updateNotesMutation.isPending}
                              data-testid={`button-save-notes-${u.id}`}
                            >
                              <Save className="w-4 h-4 text-green-600" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setEditingNotesUserId(null)}
                              data-testid={`button-cancel-notes-${u.id}`}
                            >
                              <X className="w-4 h-4" />
                            </Button>
                          </div>
                        ) : (
                          <div 
                            className="text-sm text-slate-600 cursor-pointer hover:bg-slate-100 rounded p-1 min-w-[100px] min-h-[24px]"
                            onClick={() => {
                              setEditingNotesUserId(u.id);
                              setEditingNotesValue(u.notes || "");
                            }}
                            data-testid={`text-notes-${u.id}`}
                          >
                            {u.notes || <span className="text-slate-400 italic">Click to add notes...</span>}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => openEditUserDialog(u)}
                            title="Edit user"
                            data-testid={`button-edit-${u.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setDeleteConfirmUser(u)}
                            title="Delete user"
                            className="text-slate-400 hover:text-red-500"
                            data-testid={`button-delete-${u.id}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Companies Management Section */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-slate-600" />
              <CardTitle>Companies</CardTitle>
            </div>
            <Button onClick={openAddCompanyDialog} data-testid="button-add-company">
              <Plus className="w-4 h-4 mr-2" />
              Add Company
            </Button>
          </CardHeader>
          <CardContent>
            {companiesLoading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
            ) : companies.length === 0 ? (
              <p className="text-slate-500 text-center py-4">No companies found.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Industry</TableHead>
                    <TableHead>Location</TableHead>
                    <TableHead>Contact</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {companies.map((c) => (
                    <TableRow key={c.id} data-testid={`row-company-${c.id}`}>
                      <TableCell className="font-medium">{c.name}</TableCell>
                      <TableCell className="text-slate-500">{c.industry || "—"}</TableCell>
                      <TableCell className="text-slate-500">
                        {c.city && c.state ? `${c.city}, ${c.state}` : c.city || c.state || "—"}
                      </TableCell>
                      <TableCell className="text-slate-500">{c.email || c.phone || "—"}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => openEditCompanyDialog(c)}
                            title="Edit company"
                            data-testid={`button-edit-company-${c.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setDeleteConfirmCompany(c)}
                            title="Delete company"
                            className="text-slate-400 hover:text-red-500"
                            data-testid={`button-delete-company-${c.id}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Social Accounts Management Section */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Globe className="w-5 h-5 text-slate-600" />
              <CardTitle>Social Accounts</CardTitle>
            </div>
            <Button onClick={openAddSocialDialog} data-testid="button-add-social">
              <Plus className="w-4 h-4 mr-2" />
              Add Social Channel
            </Button>
          </CardHeader>
          <CardContent>
            {socialAccountsLoading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
            ) : socialAccounts.length === 0 ? (
              <p className="text-slate-500 text-center py-4">No social accounts found.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Platform</TableHead>
                    <TableHead>Account Name</TableHead>
                    <TableHead>Channel ID</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-20"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {socialAccounts.map((s) => (
                    <TableRow key={s.id} data-testid={`row-social-${s.id}`}>
                      <TableCell className="font-medium">{getUserName(s.userId)}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">{s.platform}</Badge>
                      </TableCell>
                      <TableCell className="text-slate-500">{s.accountName || "—"}</TableCell>
                      <TableCell className="text-slate-500 font-mono text-xs">{s.channelId || "—"}</TableCell>
                      <TableCell>
                        <Badge variant={s.isActive ? "default" : "outline"}>
                          {s.isActive ? "Active" : "Inactive"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => openEditSocialDialog(s)}
                            title="Edit social account"
                            data-testid={`button-edit-social-${s.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setDeleteConfirmSocial(s)}
                            title="Delete social account"
                            className="text-slate-400 hover:text-red-500"
                            data-testid={`button-delete-social-${s.id}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </main>

      <Dialog open={userDialogOpen} onOpenChange={(open) => !open && closeUserDialog()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{userDialogMode === "add" ? "Add New User" : "Edit User"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4 max-h-[70vh] overflow-y-auto">
            <div className="space-y-2">
              <Label htmlFor="user-email">Email *</Label>
              <Input
                id="user-email"
                type="email"
                placeholder="user@example.com"
                value={userForm.email}
                onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
                data-testid="input-user-email"
              />
            </div>
            <div className="flex gap-4">
              <div className="flex-1 space-y-2">
                <Label htmlFor="user-first">First Name</Label>
                <Input
                  id="user-first"
                  placeholder="John"
                  value={userForm.firstName}
                  onChange={(e) => setUserForm({ ...userForm, firstName: e.target.value })}
                  data-testid="input-user-first"
                />
              </div>
              <div className="flex-1 space-y-2">
                <Label htmlFor="user-last">Last Name</Label>
                <Input
                  id="user-last"
                  placeholder="Doe"
                  value={userForm.lastName}
                  onChange={(e) => setUserForm({ ...userForm, lastName: e.target.value })}
                  data-testid="input-user-last"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Role *</Label>
              <Select value={userForm.role} onValueChange={(role) => setUserForm({ ...userForm, role })}>
                <SelectTrigger data-testid="select-user-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="creative">Creative</SelectItem>
                  <SelectItem value="search">Search</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Default Channel {userForm.role === "creative" && "(Required for Creative)"}</Label>
              <Select 
                value={userForm.defaultChannelId} 
                onValueChange={(channelId) => setUserForm({ ...userForm, defaultChannelId: channelId })}
              >
                <SelectTrigger data-testid="select-user-default-channel">
                  <SelectValue placeholder="Select a channel..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None</SelectItem>
                  {channels.filter(ch => ch.id).map((ch) => (
                    <SelectItem key={ch.id} value={ch.id}>
                      {ch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Assigned Channels (Admin)</Label>
              <div className="border rounded-md p-3 space-y-2 max-h-32 overflow-y-auto">
                {channels.length === 0 ? (
                  <p className="text-slate-400 text-sm">No channels available</p>
                ) : (
                  channels.map((ch) => (
                    <div key={ch.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`channel-${ch.id}`}
                        checked={userForm.channelIds.includes(ch.id)}
                        onCheckedChange={() => toggleChannelSelection(ch.id)}
                        data-testid={`checkbox-channel-${ch.id}`}
                      />
                      <label 
                        htmlFor={`channel-${ch.id}`}
                        className="text-sm cursor-pointer"
                      >
                        {ch.name}
                      </label>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="user-notes">Notes</Label>
              <Textarea
                id="user-notes"
                placeholder="Add notes about this user..."
                value={userForm.notes}
                onChange={(e) => setUserForm({ ...userForm, notes: e.target.value })}
                rows={3}
                data-testid="textarea-user-notes"
              />
            </div>
            {/* Quick Add Company/Social Channel */}
            <div className="border-t pt-4 mt-4">
              <Label className="text-slate-500 text-xs uppercase tracking-wider">Quick Actions</Label>
              <div className="flex gap-2 mt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    closeUserDialog();
                    openAddCompanyDialog();
                  }}
                  data-testid="button-add-company-dialog"
                >
                  <Building2 className="w-4 h-4 mr-2" />
                  Add Company
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    closeUserDialog();
                    openAddSocialDialog();
                  }}
                  data-testid="button-add-social-dialog"
                >
                  <Globe className="w-4 h-4 mr-2" />
                  Add Social Channel
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeUserDialog}>
              Cancel
            </Button>
            <Button
              onClick={handleSaveUser}
              disabled={!userForm.email || !userForm.role || createUserMutation.isPending || updateUserMutation.isPending}
              data-testid="button-save-user"
            >
              {(createUserMutation.isPending || updateUserMutation.isPending) ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : userDialogMode === "add" ? (
                <Plus className="w-4 h-4 mr-2" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              {userDialogMode === "add" ? "Add User" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteConfirmUser} onOpenChange={(open) => !open && setDeleteConfirmUser(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete User</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete {deleteConfirmUser?.firstName} {deleteConfirmUser?.lastName} ({deleteConfirmUser?.email})? 
              This action cannot be undone and will remove all their channel assignments.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteConfirmUser && deleteUserMutation.mutate(deleteConfirmUser.id)}
              className="bg-red-600 hover:bg-red-700"
              disabled={deleteUserMutation.isPending}
              data-testid="button-confirm-delete"
            >
              {deleteUserMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <Trash2 className="w-4 h-4 mr-2" />
              )}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Company Dialog */}
      <Dialog open={companyDialogOpen} onOpenChange={(open) => !open && closeCompanyDialog()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{companyDialogMode === "add" ? "Add New Company" : "Edit Company"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4 max-h-[70vh] overflow-y-auto">
            <div className="space-y-2">
              <Label htmlFor="company-name">Company Name *</Label>
              <Input
                id="company-name"
                placeholder="Acme Inc."
                value={companyForm.name}
                onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })}
                data-testid="input-company-name"
              />
            </div>
            <div className="flex gap-4">
              <div className="flex-1 space-y-2">
                <Label htmlFor="company-industry">Industry</Label>
                <Input
                  id="company-industry"
                  placeholder="Technology"
                  value={companyForm.industry}
                  onChange={(e) => setCompanyForm({ ...companyForm, industry: e.target.value })}
                  data-testid="input-company-industry"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="company-description">Description</Label>
              <Textarea
                id="company-description"
                placeholder="Brief description of the company..."
                value={companyForm.description}
                onChange={(e) => setCompanyForm({ ...companyForm, description: e.target.value })}
                rows={2}
                data-testid="textarea-company-description"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="company-address">Address</Label>
              <Input
                id="company-address"
                placeholder="123 Main St"
                value={companyForm.address}
                onChange={(e) => setCompanyForm({ ...companyForm, address: e.target.value })}
                data-testid="input-company-address"
              />
            </div>
            <div className="flex gap-4">
              <div className="flex-1 space-y-2">
                <Label htmlFor="company-city">City</Label>
                <Input
                  id="company-city"
                  placeholder="New York"
                  value={companyForm.city}
                  onChange={(e) => setCompanyForm({ ...companyForm, city: e.target.value })}
                  data-testid="input-company-city"
                />
              </div>
              <div className="w-24 space-y-2">
                <Label htmlFor="company-state">State</Label>
                <Input
                  id="company-state"
                  placeholder="NY"
                  value={companyForm.state}
                  onChange={(e) => setCompanyForm({ ...companyForm, state: e.target.value })}
                  data-testid="input-company-state"
                />
              </div>
              <div className="w-28 space-y-2">
                <Label htmlFor="company-zip">ZIP</Label>
                <Input
                  id="company-zip"
                  placeholder="10001"
                  value={companyForm.zipCode}
                  onChange={(e) => setCompanyForm({ ...companyForm, zipCode: e.target.value })}
                  data-testid="input-company-zip"
                />
              </div>
            </div>
            <div className="flex gap-4">
              <div className="flex-1 space-y-2">
                <Label htmlFor="company-phone">Phone</Label>
                <Input
                  id="company-phone"
                  placeholder="(555) 123-4567"
                  value={companyForm.phone}
                  onChange={(e) => setCompanyForm({ ...companyForm, phone: e.target.value })}
                  data-testid="input-company-phone"
                />
              </div>
              <div className="flex-1 space-y-2">
                <Label htmlFor="company-email">Email</Label>
                <Input
                  id="company-email"
                  type="email"
                  placeholder="contact@acme.com"
                  value={companyForm.email}
                  onChange={(e) => setCompanyForm({ ...companyForm, email: e.target.value })}
                  data-testid="input-company-email"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="company-website">Website</Label>
              <Input
                id="company-website"
                placeholder="https://www.acme.com"
                value={companyForm.website}
                onChange={(e) => setCompanyForm({ ...companyForm, website: e.target.value })}
                data-testid="input-company-website"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeCompanyDialog}>
              Cancel
            </Button>
            <Button
              onClick={handleSaveCompany}
              disabled={!companyForm.name || createCompanyMutation.isPending || updateCompanyMutation.isPending}
              data-testid="button-save-company"
            >
              {(createCompanyMutation.isPending || updateCompanyMutation.isPending) ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : companyDialogMode === "add" ? (
                <Plus className="w-4 h-4 mr-2" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              {companyDialogMode === "add" ? "Add Company" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Company Confirmation */}
      <AlertDialog open={!!deleteConfirmCompany} onOpenChange={(open) => !open && setDeleteConfirmCompany(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Company</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{deleteConfirmCompany?.name}"?
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteConfirmCompany && deleteCompanyMutation.mutate(deleteConfirmCompany.id)}
              className="bg-red-600 hover:bg-red-700"
              disabled={deleteCompanyMutation.isPending}
            >
              {deleteCompanyMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <Trash2 className="w-4 h-4 mr-2" />
              )}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Social Account Dialog */}
      <Dialog open={socialDialogOpen} onOpenChange={(open) => !open && closeSocialDialog()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{socialDialogMode === "add" ? "Add Social Channel" : "Edit Social Account"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4 max-h-[70vh] overflow-y-auto">
            <div className="space-y-2">
              <Label>User *</Label>
              <Select
                value={socialForm.userId}
                onValueChange={(userId) => setSocialForm({ ...socialForm, userId })}
                disabled={socialDialogMode === "edit"}
              >
                <SelectTrigger data-testid="select-social-user">
                  <SelectValue placeholder="Select a user..." />
                </SelectTrigger>
                <SelectContent>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.firstName} {u.lastName} ({u.email})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {socialDialogMode === "add" && (
              <div className="space-y-2">
                <Label>Platforms * (YouTube is required)</Label>
                <div className="border rounded-md p-3 space-y-2 max-h-40 overflow-y-auto">
                  {SOCIAL_PLATFORMS.map((platform) => (
                    <div key={platform.value} className="flex items-center gap-2">
                      <Checkbox
                        id={`platform-${platform.value}`}
                        checked={socialForm.platforms.includes(platform.value)}
                        onCheckedChange={() => togglePlatformSelection(platform.value)}
                        disabled={platform.required}
                        data-testid={`checkbox-platform-${platform.value}`}
                      />
                      <label
                        htmlFor={`platform-${platform.value}`}
                        className={`text-sm cursor-pointer ${platform.required ? 'font-medium' : ''}`}
                      >
                        {platform.label} {platform.required && "(Required)"}
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {socialDialogMode === "edit" && (
              <div className="space-y-2">
                <Label>Platform</Label>
                <Badge variant="secondary" className="text-sm">
                  {SOCIAL_PLATFORMS.find(p => socialForm.platforms.includes(p.value))?.label || socialForm.platforms[0]}
                </Badge>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="social-account-name">Account Name</Label>
              <Input
                id="social-account-name"
                placeholder="My YouTube Channel"
                value={socialForm.accountName}
                onChange={(e) => setSocialForm({ ...socialForm, accountName: e.target.value })}
                data-testid="input-social-account-name"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="social-account-email">Account Email</Label>
              <Input
                id="social-account-email"
                type="email"
                placeholder="account@example.com"
                value={socialForm.accountEmail}
                onChange={(e) => setSocialForm({ ...socialForm, accountEmail: e.target.value })}
                data-testid="input-social-account-email"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="social-channel-id">Channel/Page ID</Label>
              <Input
                id="social-channel-id"
                placeholder="UCa586yWZnTTfLXtZNTa5vBw"
                value={socialForm.channelId}
                onChange={(e) => setSocialForm({ ...socialForm, channelId: e.target.value })}
                data-testid="input-social-channel-id"
              />
              <p className="text-xs text-slate-500">
                For YouTube, this is the channel ID. For other platforms, enter the page/account ID.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeSocialDialog}>
              Cancel
            </Button>
            <Button
              onClick={handleSaveSocial}
              disabled={!socialForm.userId || socialForm.platforms.length === 0 || createSocialAccountMutation.isPending || updateSocialAccountMutation.isPending}
              data-testid="button-save-social"
            >
              {(createSocialAccountMutation.isPending || updateSocialAccountMutation.isPending) ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : socialDialogMode === "add" ? (
                <Plus className="w-4 h-4 mr-2" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              {socialDialogMode === "add" ? "Add Social Channel" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Social Account Confirmation */}
      <AlertDialog open={!!deleteConfirmSocial} onOpenChange={(open) => !open && setDeleteConfirmSocial(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Social Account</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this {deleteConfirmSocial?.platform} account ({deleteConfirmSocial?.accountName || deleteConfirmSocial?.channelId})?
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteConfirmSocial && deleteSocialAccountMutation.mutate(deleteConfirmSocial.id)}
              className="bg-red-600 hover:bg-red-700"
              disabled={deleteSocialAccountMutation.isPending}
            >
              {deleteSocialAccountMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <Trash2 className="w-4 h-4 mr-2" />
              )}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
