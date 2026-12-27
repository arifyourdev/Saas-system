import { Module, type DynamicModule } from '@nestjs/common';

import type { ApiConfig, WorkerConfig } from '../../platform/config/config.js';
import { CoreDb } from '../../platform/database/core-db.js';
import { FileStorage } from '../../platform/storage/file-storage.js';
import { MalwareScanner } from '../../platform/storage/malware-scanner.js';
import { EntitlementsModule } from '../entitlements/index.js';
import { Attachments } from './application/attachments.js';
import { Comments } from './application/comments.js';
import { AttachmentsController } from './http/attachments.controller.js';
import { CommentsController } from './http/comments.controller.js';
import { FileDeletion } from './worker/file-deletion.consumer.js';
import { FileScan } from './worker/file-scan.consumer.js';

@Module({})
export class CollaborationModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: CollaborationModule,
      imports: [EntitlementsModule],
      controllers: [CommentsController, AttachmentsController],
      providers: [{ provide: FileStorage, useFactory: () => new FileStorage(config) }, Attachments, Comments],
    };
  }
}

/** The worker side: scanning uploads and deleting files. */
@Module({})
export class CollaborationWorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: CollaborationWorkerModule,
      providers: [
        { provide: FileStorage, useFactory: () => new FileStorage(config) },
        {
          provide: FileScan,
          inject: [CoreDb, FileStorage],
          useFactory: (db: CoreDb, storage: FileStorage) =>
            new FileScan(db, storage, new MalwareScanner(config.SCANNER_URL)),
        },
        {
          provide: FileDeletion,
          inject: [CoreDb, FileStorage],
          useFactory: (db: CoreDb, storage: FileStorage) => new FileDeletion(db, storage),
        },
      ],
      exports: [FileScan, FileDeletion],
    };
  }
}
