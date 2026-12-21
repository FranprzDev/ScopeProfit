import { Injectable, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { BriefData, DocumentData, TiptapNode } from '@scopeprofit/contracts';
import { PrismaService } from '../../prisma.service';
import { StorageService } from '../storage/storage.service';
import { markdown, render, validateEditor } from './render';
import { ProjectStatus } from '@prisma/client';
import { validateBriefForSave } from '../brief/brief.validation';
import { isAnonymousUser } from '../../security';

type Artifact = { path: string; checksum: string; size: number };
type Artifacts = Record<'md' | 'pdf' | 'docx', Artifact>;
function fail(code: string, message: string, status = 409): never {
  throw new HttpException({ code, message }, status);
}
const json = (value: unknown) => value as Prisma.InputJsonValue;
@Injectable()
export class DocumentsService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
  ) {}
  async latest(projectId: string) {
    const document = await this.prisma.document.findUnique({
      where: { projectId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
    });
    return document?.versions[0] || null;
  }
  async saveDraft(tx: Prisma.TransactionClient, projectId: string, actorId: string) {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      include: {
        owner: true,
        brief: true,
        document: { include: { versions: { orderBy: { version: 'desc' }, take: 1 } } },
      },
    });
    if (!project?.brief) return fail('BRIEF_NOT_FOUND', 'Brief not found', 404);
    if (['approved', 'delivered', 'archived'].includes(project.status))
      return fail('PROJECT_LOCKED', 'Project is not editable');
    const current = project.document?.currentVersion ?? 0;
    const previous = project.document?.versions[0];
    const data: DocumentData = {
      projectName: project.name,
      clientName: project.clientName || 'Cliente',
      author: project.owner.email || 'Profesional',
      date: new Date().toISOString(),
      version: current + 1,
      brief: project.brief.data as unknown as BriefData,
      editorContent: (previous?.editorContent as unknown as TiptapNode) || null,
      manualEditsRequireReview:
        !!previous?.editorContent &&
        (previous.briefVersion !== project.brief.version ||
          (previous.data as unknown as DocumentData).manualEditsRequireReview === true),
    };
    const document = await tx.document.upsert({
      where: { projectId },
      create: { projectId },
      update: {},
    });
    const updated = await tx.document.updateMany({
      where: { id: document.id, currentVersion: current },
      data: { currentVersion: current + 1 },
    });
    if (updated.count !== 1) return fail('VERSION_CONFLICT', 'Document changed during save');
    const saved = await tx.documentVersion.create({
      data: {
        documentId: document.id,
        version: current + 1,
        briefVersion: project.brief.version,
        data: json(data),
        editorContent: data.editorContent ? json(data.editorContent) : Prisma.JsonNull,
        artifacts: {},
      },
    });
    await tx.project.update({ where: { id: projectId }, data: { status: 'in_review' } });
    await tx.auditEvent.create({
      data: {
        projectId,
        actorId,
        action: 'document.draft_saved',
        result: 'success',
        metadata: { version: saved.version, briefVersion: saved.briefVersion },
      },
    });
    return saved;
  }
  async generate(
    projectId: string,
    actorId: string,
    editorContent?: unknown,
    expectedVersion?: number,
  ) {
    let validatedEditorContent: TiptapNode | undefined;
    if (editorContent) {
      try {
        validatedEditorContent = editorContent as TiptapNode;
        validateEditor(validatedEditorContent);
        if (validatedEditorContent.type !== 'doc') throw new Error();
      } catch {
        fail('INVALID_EDITOR_CONTENT', 'Invalid document editor content', 400);
      }
    }
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: {
        owner: true,
        brief: true,
        document: { include: { versions: { orderBy: { version: 'desc' }, take: 1 } } },
      },
    });
    if (!project?.brief) return fail('BRIEF_NOT_FOUND', 'Brief not found', 404);
    if (
      project.status === ProjectStatus.approved ||
      project.status === ProjectStatus.delivered ||
      project.status === ProjectStatus.archived
    )
      return fail('PROJECT_LOCKED', 'Project is not editable');
    const previous = project.document?.versions[0];
    const current = project.document?.currentVersion || 0;
    if (expectedVersion !== undefined && expectedVersion !== current)
      return fail('VERSION_CONFLICT', 'Document changed; reload before saving');
    const version = current + 1;
    const data: DocumentData = {
      projectName: project.name,
      clientName: project.clientName || 'Cliente',
      author: project.owner.email || 'Profesional',
      date: new Date().toISOString(),
      version,
      brief: project.brief.data as unknown as BriefData,
      editorContent:
        validatedEditorContent || (previous?.editorContent as unknown as TiptapNode) || null,
      manualEditsRequireReview:
        !validatedEditorContent &&
        !!previous?.editorContent &&
        (previous.briefVersion !== project.brief.version ||
          (previous.data as unknown as DocumentData).manualEditsRequireReview === true),
    };
    const buffers = await render(data);
    const artifacts = {} as Artifacts;
    const generation = randomUUID();
    try {
      const writes = await Promise.allSettled(
        (['md', 'pdf', 'docx'] as const).map(
          async (format) =>
            (artifacts[format] = await this.storage.write(
              `${projectId}/documents/${version}/${generation}.${format}`,
              buffers[format],
            )),
        ),
      );
      const failed = writes.find(
        (write): write is PromiseRejectedResult => write.status === 'rejected',
      );
      if (failed) throw failed.reason;
      return await this.prisma.$transaction(
        async (tx) => {
          const live = await tx.project.findUnique({
            where: { id: projectId },
            include: { brief: true },
          });
          if (
            !live ||
            live.brief?.version !== project.brief!.version ||
            live.status === ProjectStatus.approved ||
            live.status === ProjectStatus.delivered ||
            live.status === ProjectStatus.archived
          )
            return fail('VERSION_CONFLICT', 'Project changed during generation');
          const document = await tx.document.upsert({
            where: { projectId },
            create: { projectId },
            update: {},
          });
          const updated = await tx.document.updateMany({
            where: { id: document.id, currentVersion: current },
            data: { currentVersion: version },
          });
          if (updated.count !== 1)
            return fail('VERSION_CONFLICT', 'Document changed during generation');
          const saved = await tx.documentVersion.create({
            data: {
              documentId: document.id,
              version,
              briefVersion: project.brief!.version,
              data: json(data),
              editorContent: data.editorContent ? json(data.editorContent) : Prisma.JsonNull,
              artifacts: json(artifacts),
            },
          });
          await tx.project.update({ where: { id: projectId }, data: { status: 'in_review' } });
          await tx.auditEvent.create({
            data: {
              projectId,
              actorId,
              action: validatedEditorContent ? 'document.edited' : 'document.generated',
              result: 'success',
              metadata: { version, briefVersion: project.brief!.version },
            },
          });
          return saved;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      const live = await this.prisma.documentVersion.findFirst({
        where: { version, document: { projectId } },
        select: { artifacts: true },
      });
      const referenced = new Set(
        Object.values((live?.artifacts ?? {}) as Partial<Artifacts>).map(
          (artifact) => artifact!.path,
        ),
      );
      await Promise.all(
        Object.values(artifacts)
          .filter((artifact) => !referenced.has(artifact.path))
          .map((artifact) => this.storage.remove(artifact.path)),
      );
      throw error;
    }
  }

  async download(projectId: string, version: number, format: 'md' | 'pdf' | 'docx') {
    if (!['md', 'pdf', 'docx'].includes(format))
      return fail('INVALID_FORMAT', 'Unknown document format', 400);
    const saved = await this.prisma.documentVersion.findFirst({
      where: { version, document: { projectId } },
    });
    if (!saved) return fail('DOCUMENT_NOT_FOUND', 'Document not found', 404);
    let artifacts = saved.artifacts as unknown as Partial<Artifacts>;
    if (!artifacts[format]) {
      const data = saved.data as unknown as DocumentData;
      const buffers = format === 'md' ? { md: Buffer.from(markdown(data)) } : await render(data);
      const generated = { ...artifacts };
      const generation = randomUUID();
      await Promise.all(
        (Object.keys(buffers) as Array<keyof typeof buffers>).map(
          async (kind) =>
            (generated[kind] = await this.storage.write(
              `${projectId}/documents/${version}/${generation}.${kind}`,
              buffers[kind],
            )),
        ),
      );
      let previous = saved.artifacts;
      for (let attempt = 0; attempt < 3; attempt++) {
        const updated = await this.prisma.documentVersion.updateMany({
          where: { id: saved.id, artifacts: { equals: previous as Prisma.InputJsonValue } },
          data: { artifacts: json({ ...(previous as object), ...generated }) },
        });
        const live = await this.prisma.documentVersion.findUniqueOrThrow({
          where: { id: saved.id },
        });
        artifacts = live.artifacts as unknown as Artifacts;
        if (updated.count || artifacts[format]) break;
        previous = live.artifacts;
      }
    }
    const artifact = artifacts[format];
    if (!artifact) return fail('DOCUMENT_NOT_FOUND', 'Document artifact not found', 404);
    return {
      buffer: await this.storage.read(artifact.path),
      name: `scope-${projectId}-v${version}.${format}`,
      mimeType: {
        md: 'text/markdown; charset=utf-8',
        pdf: 'application/pdf',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }[format],
    };
  }
  /**
   * Approves the current document version and locks the project. Approval never emails the
   * client: the professional hands them an export link instead.
   */
  async approve(
    projectId: string,
    userId: string,
    version: number,
    options: { manualEditsReviewed?: boolean } = {},
  ) {
    await this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (user?.role !== 'professional')
          return fail('FORBIDDEN', 'Professional access required', 403);
        const project = await tx.project.findUnique({
          where: { id: projectId },
          include: { brief: true, document: true },
        });
        if (!project?.document || (isAnonymousUser(user) && project.ownerId !== user.id))
          return fail('DOCUMENT_NOT_FOUND', 'Document not found', 404);
        if (project.status === ProjectStatus.archived)
          return fail('PROJECT_LOCKED', 'Archived projects cannot be approved or delivered');
        if (project.document.currentVersion !== version)
          return fail('VERSION_CONFLICT', 'Approve the current document version');
        const saved = await tx.documentVersion.findUnique({
          where: { documentId_version: { documentId: project.document.id, version } },
        });
        if (!saved || saved.briefVersion !== project.brief?.version)
          return fail('VERSION_CONFLICT', 'Document does not match current brief');
        if (saved.approvedAt) return;
        if (
          !['in_review', 'changes_requested'].includes(project.status) ||
          ['pending', 'running'].includes(project.agentStatus)
        )
          return fail('PROJECT_NOT_REVIEWABLE', 'Project is not ready for review');
        if (
          (saved.data as unknown as DocumentData).manualEditsRequireReview &&
          !options.manualEditsReviewed
        )
          return fail(
            'MANUAL_EDITS_REVIEW_REQUIRED',
            'Review carried-forward manual terms against the current brief before approval',
          );
        const brief = validateBriefForSave(project.brief.data);
        const incomplete: string[] = [];
        if (!brief.summary.trim()) incomplete.push('summary');
        if (!brief.requirements.length) incomplete.push('requirements');
        if (!brief.included.length) incomplete.push('included');
        if (!brief.excluded.length) incomplete.push('excluded');
        if (!brief.assumptions.length) incomplete.push('assumptions');
        if (!brief.acceptanceCriteria.length) incomplete.push('acceptanceCriteria');
        if (!brief.nextSteps.length) incomplete.push('nextSteps');
        if (!brief.estimates.length) incomplete.push('estimates');
        if (brief.requirements.some((r) => !r.source.trim()))
          incomplete.push('requirements without a source quote');
        if (
          brief.estimates.some(
            (e) =>
              !Number.isFinite(e.minHours) ||
              !Number.isFinite(e.maxHours) ||
              e.minHours < 0 ||
              e.maxHours < e.minHours,
          )
        )
          incomplete.push('estimates with invalid hour ranges');
        if (incomplete.length)
          return fail(
            'DOCUMENT_INCOMPLETE',
            `Complete these sections before approval: ${incomplete.join(', ')}`,
          );
        if (brief.risks.some((r) => r.severity === 'red' && !r.mitigation.trim()))
          return fail('UNMITIGATED_RISK', 'Red risks require an explicit mitigation or assumption');
        if (brief.questions.some((q) => q.blocksEstimate))
          return fail('ESTIMATE_BLOCKED', 'Resolve blocking questions before approval');
        await tx.documentVersion.update({
          where: { id: saved.id },
          data: {
            status: 'approved',
            approvedBy: userId,
            approvedAt: new Date(),
          },
        });
        await tx.project.update({
          where: { id: projectId },
          data: { status: ProjectStatus.approved },
        });
        await tx.auditEvent.create({
          data: {
            projectId,
            actorId: userId,
            action: 'document.approved',
            result: 'success',
            metadata: { version, manualEditsReviewed: options.manualEditsReviewed === true },
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    const document = await this.prisma.document.findUniqueOrThrow({ where: { projectId } });
    return this.prisma.documentVersion.findUniqueOrThrow({
      where: { documentId_version: { documentId: document.id, version } },
    });
  }
}
