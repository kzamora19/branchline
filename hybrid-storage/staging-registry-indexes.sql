-- Cover both composite foreign keys without altering existing application objects.
create index branchline_files_versions_file_scope_idx on branchline_files.versions(file_id,scope_id);
create index branchline_files_versions_object_scope_idx on branchline_files.versions(object_id,scope_id);
