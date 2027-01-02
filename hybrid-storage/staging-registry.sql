-- Additive registry foundation. Apply only to an isolated staging database.
-- No provider credentials, application row references, or legacy mutations.
-- Do not expose this schema through PostgREST. The trusted gateway must authorize
-- against each app's existing policies before using a dedicated backend DB role.
begin;
create schema branchline_files;
revoke all on schema branchline_files from public, anon, authenticated, service_role;
alter default privileges in schema branchline_files revoke all on tables from public, anon, authenticated, service_role;
alter default privileges in schema branchline_files revoke all on functions from public, anon, authenticated, service_role;

create table branchline_files.scopes (
  id uuid primary key default gen_random_uuid(),
  app text not null check (app in ('branchline','sales-tracker','megaframe','megaflyer','megapost','data-desk','workspace')),
  authority_realm text not null check (char_length(authority_realm) between 1 and 128),
  access_scope text not null check (access_scope in ('owner','branch','company')),
  subject_key text not null check (char_length(subject_key) between 1 and 128),
  created_at timestamptz not null default now(),
  unique(app,authority_realm,access_scope,subject_key)
);
create table branchline_files.objects (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references branchline_files.scopes(id),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check(size_bytes >= 0),
  mime_type text not null check (char_length(mime_type) between 1 and 255),
  drive_file_id text not null unique check (drive_file_id ~ '^[A-Za-z0-9_-]{8,200}$'),
  drive_parent_id text not null check (drive_parent_id ~ '^[A-Za-z0-9_-]{8,200}$'),
  verified_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique(scope_id,sha256,size_bytes,mime_type),
  unique(id,scope_id)
);
create table branchline_files.files (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid not null references branchline_files.scopes(id),
  logical_key text not null check (char_length(logical_key) between 1 and 512),
  display_name text not null check (char_length(display_name) between 1 and 255),
  file_kind text not null check (file_kind in ('import-source','product-photo','marketing-asset','template','overlay','project','generated','archive','branding')),
  owner_subject text not null check (char_length(owner_subject) between 1 and 128),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique(scope_id,logical_key),
  unique(id,scope_id)
);
create table branchline_files.versions (
  file_id uuid not null,
  scope_id uuid not null,
  revision bigint not null check (revision > 0),
  object_id uuid not null,
  actor_subject text not null check (char_length(actor_subject) between 1 and 128),
  created_at timestamptz not null default now(),
  legacy_locator text,
  primary key(file_id,revision),
  foreign key(file_id,scope_id) references branchline_files.files(id,scope_id),
  foreign key(object_id,scope_id) references branchline_files.objects(id,scope_id)
);
create table branchline_files.operations (
  scope_id uuid not null references branchline_files.scopes(id),
  actor_subject text not null check (char_length(actor_subject) between 1 and 128),
  request_id uuid not null,
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  action text not null check(action in ('upload','version','soft-delete','restore','copy-legacy')),
  status text not null default 'pending' check(status in ('pending','verified','committed','retryable','failed')),
  attempts integer not null default 0 check(attempts >= 0),
  next_retry_at timestamptz,
  candidate_drive_id text check(candidate_drive_id ~ '^[A-Za-z0-9_-]{8,200}$'),
  error_code text check(error_code ~ '^[A-Z0-9_]{1,64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(scope_id,actor_subject,request_id)
);
create table branchline_files.audit_events (
  id uuid primary key default gen_random_uuid(),
  scope_id uuid references branchline_files.scopes(id),
  actor_subject text not null check (char_length(actor_subject) between 1 and 128),
  action text not null check (char_length(action) between 1 and 64),
  outcome text not null check(outcome in ('allowed','denied','completed','failed')),
  request_id uuid,
  error_code text check(error_code ~ '^[A-Z0-9_]{1,64}$'),
  created_at timestamptz not null default now()
);
create index branchline_files_list_idx on branchline_files.files(scope_id,updated_at desc,id) where deleted_at is null;
create index branchline_files_retry_idx on branchline_files.operations(next_retry_at) where status='retryable';
create index branchline_files_object_ref_idx on branchline_files.versions(object_id);
create index branchline_files_audit_idx on branchline_files.audit_events(scope_id,created_at desc);

alter table branchline_files.scopes enable row level security;
alter table branchline_files.objects enable row level security;
alter table branchline_files.files enable row level security;
alter table branchline_files.versions enable row level security;
alter table branchline_files.operations enable row level security;
alter table branchline_files.audit_events enable row level security;

-- No policies or grants: default denied until a reviewed trusted gateway exists.
revoke all on all tables in schema branchline_files from public, anon, authenticated, service_role;
revoke all on all sequences in schema branchline_files from public, anon, authenticated, service_role;
commit;
