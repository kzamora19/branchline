import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMigrationCopy } from './migration-policy.mjs';
const cases=[
  [
    "valid copy",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    true
  ],
  [
    "stale revision",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v2"
    },
    false
  ],
  [
    "modified bytes",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 103,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "modified hash",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "public file",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": false,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "wrong parent",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "different_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "vault root",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "vault_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "vault_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "unknown vault IDs",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "protected release",
    {
      "source": {
        "bucket": "megaframe-editor-release",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "backup bucket",
    {
      "source": {
        "bucket": "branchline-recovery",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "unknown bucket",
    {
      "source": {
        "bucket": "unreviewed",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "no independent readback",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": false,
        "privateVerified": true,
        "independentReadback": false
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ],
  [
    "trashed file",
    {
      "source": {
        "bucket": "flyer-product-photos",
        "key": "test/item.png",
        "revision": "v1",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104
      },
      "destination": {
        "fileId": "synthetic_file",
        "parentId": "operational_parent",
        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "sizeBytes": 104,
        "trashed": true,
        "privateVerified": true,
        "independentReadback": true
      },
      "allowedParent": "operational_parent",
      "backupParentIds": [
        "vault_parent"
      ],
      "currentSourceRevision": "v1"
    },
    false
  ]
];
for(const [name,input,expected] of cases) test(name,()=>assert.equal(verifyMigrationCopy(input).verified,expected));
