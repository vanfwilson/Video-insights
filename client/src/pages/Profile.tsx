import { useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { CloudStorageSettings } from "@/components/CloudStorageSettings";
import {
  User,
  Building2,
  Plus,
  Cloud,
  Lock,
  Trash2,
  MapPin,
  ExternalLink,
  Loader2,
} from "lucide-react";
import { Link } from "wouter";

interface ClientBusiness {
  id: number;
  userId: string;
  name: string;
  address: string;
  googleBusinessUrl: string | null;
  keyword: string;
  businessType: string;
  zipCode: string | null;
  city: string | null;
  state: string | null;
  notes: string | null;
  isActive: boolean | null;
  createdAt: string;
}

export default function Profile() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [showAddCompany, setShowAddCompany] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);

  const { data: companies = [], isLoading: loadingCompanies } = useQuery<ClientBusiness[]>({
    queryKey: ["/api/leads/clients"],
  });

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center gap-4 mb-6">
          <Avatar className="h-16 w-16">
            <AvatarImage src={user?.profileImageUrl || ""} />
            <AvatarFallback className="text-xl">
              {user?.firstName?.[0] || user?.email?.[0]?.toUpperCase() || "U"}
            </AvatarFallback>
          </Avatar>
          <div>
            <h1 className="text-2xl font-semibold">
              {user?.firstName ? `${user.firstName} ${user.lastName || ""}`.trim() : user?.email}
            </h1>
            <p className="text-muted-foreground">{user?.email}</p>
            <Badge variant="outline" className="mt-1">{user?.role}</Badge>
          </div>
        </div>

        <Tabs defaultValue="companies" className="space-y-4">
          <TabsList>
            <TabsTrigger value="companies" className="gap-2">
              <Building2 className="w-4 h-4" />
              My Companies
            </TabsTrigger>
            <TabsTrigger value="storage" className="gap-2">
              <Cloud className="w-4 h-4" />
              Cloud Storage
            </TabsTrigger>
            <TabsTrigger value="account" className="gap-2">
              <User className="w-4 h-4" />
              Account
            </TabsTrigger>
          </TabsList>

          <TabsContent value="companies" className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Building2 className="w-5 h-5" />
                    My Companies
                  </CardTitle>
                  <CardDescription>
                    Manage your business profiles for local market research
                  </CardDescription>
                </div>
                <Dialog open={showAddCompany} onOpenChange={setShowAddCompany}>
                  <DialogTrigger asChild>
                    <Button size="sm" data-testid="button-add-company">
                      <Plus className="w-4 h-4 mr-2" />
                      Add Company
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-w-lg">
                    <DialogHeader>
                      <DialogTitle>Add New Company</DialogTitle>
                    </DialogHeader>
                    <AddCompanyForm
                      onSuccess={() => {
                        setShowAddCompany(false);
                        queryClient.invalidateQueries({ queryKey: ["/api/leads/clients"] });
                      }}
                    />
                  </DialogContent>
                </Dialog>
              </CardHeader>
              <CardContent>
                {loadingCompanies ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
                  </div>
                ) : companies.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Building2 className="w-12 h-12 mx-auto mb-3 opacity-50" />
                    <p>No companies added yet</p>
                    <p className="text-sm mt-1">Add a company to start local market research</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {companies.map((company) => (
                      <CompanyCard key={company.id} company={company} />
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="storage">
            <CloudStorageSettings />
          </TabsContent>

          <TabsContent value="account" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Lock className="w-5 h-5" />
                  Security
                </CardTitle>
                <CardDescription>
                  Manage your account security settings
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Dialog open={showChangePassword} onOpenChange={setShowChangePassword}>
                  <DialogTrigger asChild>
                    <Button variant="outline" data-testid="button-change-password">
                      Change Password
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Change Password</DialogTitle>
                    </DialogHeader>
                    <ChangePasswordForm onSuccess={() => setShowChangePassword(false)} />
                  </DialogContent>
                </Dialog>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function CompanyCard({ company }: { company: ClientBusiness }) {
  const { toast } = useToast();

  const deleteMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/leads/clients/${company.id}`),
    onSuccess: () => {
      toast({ title: "Company deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/leads/clients"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to delete", description: err.message, variant: "destructive" });
    },
  });

  return (
    <div className="flex items-center justify-between p-4 border rounded-lg">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 bg-primary/10 rounded-lg flex items-center justify-center">
          <Building2 className="w-5 h-5 text-primary" />
        </div>
        <div>
          <h4 className="font-medium">{company.name}</h4>
          <div className="flex items-center gap-1 text-sm text-muted-foreground">
            <MapPin className="w-3 h-3" />
            {company.city && company.state
              ? `${company.city}, ${company.state}`
              : company.zipCode || company.address}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Industry: {company.keyword}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {company.googleBusinessUrl && (
          <Button
            variant="ghost"
            size="icon"
            asChild
            data-testid={`button-google-${company.id}`}
          >
            <a href={company.googleBusinessUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="w-4 h-4" />
            </a>
          </Button>
        )}
        <Link href="/leads">
          <Button variant="outline" size="sm" data-testid={`button-research-${company.id}`}>
            Research
          </Button>
        </Link>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => {
            if (confirm("Delete this company?")) {
              deleteMutation.mutate();
            }
          }}
          disabled={deleteMutation.isPending}
          data-testid={`button-delete-company-${company.id}`}
        >
          {deleteMutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Trash2 className="w-4 h-4 text-destructive" />
          )}
        </Button>
      </div>
    </div>
  );
}

function AddCompanyForm({ onSuccess }: { onSuccess: () => void }) {
  const { toast } = useToast();
  const [formData, setFormData] = useState({
    name: "",
    address: "",
    googleBusinessUrl: "",
    keyword: "",
    zipCode: "",
    city: "",
    state: "",
  });

  const createMutation = useMutation({
    mutationFn: (data: typeof formData) =>
      apiRequest("POST", "/api/leads/clients", {
        ...data,
        businessType: "ideal_customer",
      }),
    onSuccess: () => {
      toast({ title: "Company added" });
      onSuccess();
    },
    onError: (err: any) => {
      toast({ title: "Failed to add company", description: err.message, variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name || !formData.address || !formData.keyword) {
      toast({ title: "Please fill required fields", variant: "destructive" });
      return;
    }
    createMutation.mutate(formData);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="name">Business Name *</Label>
        <Input
          id="name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder="Your Company Name"
          required
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="address">Address *</Label>
        <Input
          id="address"
          value={formData.address}
          onChange={(e) => setFormData({ ...formData, address: e.target.value })}
          placeholder="123 Main St"
          required
        />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div className="space-y-2">
          <Label htmlFor="city">City</Label>
          <Input
            id="city"
            value={formData.city}
            onChange={(e) => setFormData({ ...formData, city: e.target.value })}
            placeholder="City"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="state">State</Label>
          <Input
            id="state"
            value={formData.state}
            onChange={(e) => setFormData({ ...formData, state: e.target.value })}
            placeholder="CA"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="zipCode">ZIP Code</Label>
          <Input
            id="zipCode"
            value={formData.zipCode}
            onChange={(e) => setFormData({ ...formData, zipCode: e.target.value })}
            placeholder="90210"
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="keyword">Industry/Keyword *</Label>
        <Input
          id="keyword"
          value={formData.keyword}
          onChange={(e) => setFormData({ ...formData, keyword: e.target.value })}
          placeholder="e.g., Coffee Shop, Dentist, Auto Repair"
          required
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="googleBusinessUrl">Google Business URL (optional)</Label>
        <Input
          id="googleBusinessUrl"
          value={formData.googleBusinessUrl}
          onChange={(e) => setFormData({ ...formData, googleBusinessUrl: e.target.value })}
          placeholder="https://maps.google.com/..."
        />
      </div>
      <Button type="submit" className="w-full" disabled={createMutation.isPending}>
        {createMutation.isPending ? (
          <Loader2 className="w-4 h-4 animate-spin mr-2" />
        ) : (
          <Plus className="w-4 h-4 mr-2" />
        )}
        Add Company
      </Button>
    </form>
  );
}

function ChangePasswordForm({ onSuccess }: { onSuccess: () => void }) {
  const { toast } = useToast();
  const [formData, setFormData] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });

  const changeMutation = useMutation({
    mutationFn: (data: { currentPassword: string; newPassword: string }) =>
      apiRequest("POST", "/api/auth/change-password", data),
    onSuccess: () => {
      toast({ title: "Password changed successfully" });
      onSuccess();
    },
    onError: (err: any) => {
      toast({ title: "Failed to change password", description: err.message, variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.newPassword !== formData.confirmPassword) {
      toast({ title: "Passwords don't match", variant: "destructive" });
      return;
    }
    if (formData.newPassword.length < 6) {
      toast({ title: "Password must be at least 6 characters", variant: "destructive" });
      return;
    }
    changeMutation.mutate({
      currentPassword: formData.currentPassword,
      newPassword: formData.newPassword,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="currentPassword">Current Password</Label>
        <Input
          id="currentPassword"
          type="password"
          value={formData.currentPassword}
          onChange={(e) => setFormData({ ...formData, currentPassword: e.target.value })}
          required
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="newPassword">New Password</Label>
        <Input
          id="newPassword"
          type="password"
          value={formData.newPassword}
          onChange={(e) => setFormData({ ...formData, newPassword: e.target.value })}
          required
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirmPassword">Confirm New Password</Label>
        <Input
          id="confirmPassword"
          type="password"
          value={formData.confirmPassword}
          onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
          required
        />
      </div>
      <Button type="submit" className="w-full" disabled={changeMutation.isPending}>
        {changeMutation.isPending ? (
          <Loader2 className="w-4 h-4 animate-spin mr-2" />
        ) : (
          <Lock className="w-4 h-4 mr-2" />
        )}
        Change Password
      </Button>
    </form>
  );
}
