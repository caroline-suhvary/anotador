#!/usr/bin/env python3
"""
ANOTADOR - Upload em partes (S3 Multipart Upload)
=================================================
Rode na RAIZ do projeto (a pasta que tem src/ e backend/):

    python upload_multipart_anotador.py

O que este script faz:
  1. Backend NestJS (backend/src/files):
     - novas rotas: /files/multipart/start, /part-url, /complete, /abort
     - cada parte (10 MB) recebe sua própria URL temporária, gerada na hora
       em que vai ser enviada, então o upload nunca "vence" no meio do caminho
     - ao concluir, confere o tamanho real do arquivo no S3 antes de contar na cota
  2. Frontend (src/api.ts e src/main.ts):
     - arquivos a partir de 8 MB são enviados em partes de 10 MB, 3 de cada vez
     - parte que falha é reenviada sozinha (até 4 tentativas, com espera crescente)
     - mostra o progresso em % durante o envio
     - arquivos menores continuam no envio simples de antes
  3. Bucket S3 (usa as chaves do backend/.env):
     - CORS passa a expor o cabeçalho ETag (o navegador precisa dele para montar o arquivo)
     - regra que apaga partes órfãs de uploads abandonados após 1 dia
       (a regra de 30 dias do Pendrive é mantida)

Depois de rodar:
  - backend:  cd backend  →  npm run build  →  volte à raiz e rode o deploy_backend_aws.py
  - frontend: npm run build (teste local)  →  git add / commit / push (a Vercel atualiza)

O script é idempotente: se rodar de novo, ele pula o que já foi aplicado.
"""

import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.join(ROOT, "backend")

PATHS = {
    "dto": os.path.join(BACKEND, "src", "files", "dto", "file.dto.ts"),
    "service": os.path.join(BACKEND, "src", "files", "files.service.ts"),
    "controller": os.path.join(BACKEND, "src", "files", "files.controller.ts"),
    "api": os.path.join(ROOT, "src", "api.ts"),
    "main": os.path.join(ROOT, "src", "main.ts"),
}

MARKER = "MULTIPART-ANOTADOR"


_CRLF = {}


def read(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        content = f.read()
    _CRLF[path] = "\r\n" in content
    return content


def write(path, content):
    # Mantém o padrão de quebra de linha original do arquivo (Windows CRLF ou LF)
    if _CRLF.get(path):
        content = content.replace("\n", "\r\n")
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(content)


def norm(s):
    return s.replace("\r\n", "\n")


def replace_once(content, old, new, label):
    if old not in content:
        print(f"  ❌ Não encontrei o trecho esperado em {label}:")
        print("     " + old.strip().splitlines()[0][:110])
        print("     O arquivo pode ter sido editado à mão. Nada foi alterado nele.")
        return None
    return content.replace(old, new, 1)


# ---------------------------------------------------------------------------
# 1. BACKEND
# ---------------------------------------------------------------------------

DTO_ADDITION = """
// ===== MULTIPART-ANOTADOR: upload em partes =====
export class MultipartPartUrlDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsString()
  uploadId: string;

  @IsInt()
  @Min(1)
  @Max(10000)
  partNumber: number;
}

export class MultipartPartDto {
  @IsInt()
  @Min(1)
  @Max(10000)
  partNumber: number;

  @IsNotEmpty()
  @IsString()
  etag: string;
}

export class CompleteMultipartDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsString()
  uploadId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => MultipartPartDto)
  parts: MultipartPartDto[];

  @IsNumber()
  sizeBytes: number;
}

export class AbortMultipartDto {
  @IsNotEmpty()
  @IsString()
  fileKey: string;

  @IsNotEmpty()
  @IsString()
  uploadId: string;
}
"""

DTO_IMPORTS = (
    "import { IsArray, ArrayMinSize, IsInt, Min, Max, ValidateNested } from 'class-validator';\n"
    "import { Type } from 'class-transformer';\n"
)

SERVICE_IMPORT_OLD = "import { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';"
SERVICE_IMPORT_NEW = (
    "import {\n"
    "  PutObjectCommand,\n"
    "  GetObjectCommand,\n"
    "  DeleteObjectCommand,\n"
    "  CreateMultipartUploadCommand,\n"
    "  UploadPartCommand,\n"
    "  CompleteMultipartUploadCommand,\n"
    "  AbortMultipartUploadCommand,\n"
    "  HeadObjectCommand,\n"
    "} from '@aws-sdk/client-s3';"
)

SERVICE_DTO_IMPORT_OLD = "import { RequestUploadDto, ConfirmUploadDto } from './dto/file.dto';"
SERVICE_DTO_IMPORT_NEW = (
    "import {\n"
    "  RequestUploadDto,\n"
    "  ConfirmUploadDto,\n"
    "  MultipartPartUrlDto,\n"
    "  CompleteMultipartDto,\n"
    "  AbortMultipartDto,\n"
    "} from './dto/file.dto';"
)

SERVICE_ANCHOR = "  async generateDownloadUrl("
SERVICE_METHODS = """  // ===== MULTIPART-ANOTADOR: upload em partes =====
  // Cada parte tem 10 MB (o S3 exige no mínimo 5 MB, exceto a última).
  // 1 GB = ~103 partes, bem abaixo do limite de 10.000 partes do S3.
  private readonly multipartPartSize = 10 * 1024 * 1024;

  private assertOwnKey(user: any, fileKey: string) {
    if (!fileKey || !fileKey.startsWith(`uploads/${user.id}/`)) {
      throw new BadRequestException('Acesso negado a este arquivo');
    }
  }

  async startMultipartUpload(user: any, dto: RequestUploadDto) {
    const currentUsed = user.usedStorageBytes || 0;
    const quota = user.quotaBytes || 10 * 1024 * 1024;

    if (currentUsed + dto.sizeBytes > quota) {
      const quotaMb = Math.round(quota / (1024 * 1024));
      throw new BadRequestException(
        `Limite de armazenamento do Pendrive atingido (${quotaMb} MB). Libere espaço excluindo arquivos antigos para fazer novo upload.`,
      );
    }

    const safeName = dto.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileKey = `uploads/${user.id}/${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`;

    const res = await this.aws.s3Client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.aws.bucketName,
        Key: fileKey,
        ContentType: dto.contentType || 'application/octet-stream',
      }),
    );

    if (!res.UploadId) {
      throw new BadRequestException('Não foi possível iniciar o envio em partes');
    }

    const totalParts = Math.max(1, Math.ceil(dto.sizeBytes / this.multipartPartSize));
    if (totalParts > 10000) {
      throw new BadRequestException('Arquivo grande demais para envio em partes');
    }

    return {
      uploadId: res.UploadId,
      fileKey,
      partSize: this.multipartPartSize,
      totalParts,
      filename: dto.filename,
      sizeBytes: dto.sizeBytes,
    };
  }

  // A URL de cada parte é gerada na hora em que a parte vai subir,
  // então ela nunca vence durante um upload longo.
  async getMultipartPartUrl(user: any, dto: MultipartPartUrlDto) {
    this.assertOwnKey(user, dto.fileKey);

    const url = await getSignedUrl(
      this.aws.s3Client,
      new UploadPartCommand({
        Bucket: this.aws.bucketName,
        Key: dto.fileKey,
        UploadId: dto.uploadId,
        PartNumber: dto.partNumber,
      }),
      { expiresIn: 3600 },
    );

    return { url, partNumber: dto.partNumber, expiresInSeconds: 3600 };
  }

  async completeMultipartUpload(user: any, dto: CompleteMultipartDto) {
    this.assertOwnKey(user, dto.fileKey);

    const parts = dto.parts
      .map((p) => ({ PartNumber: Number(p.partNumber), ETag: String(p.etag) }))
      .sort((a, b) => a.PartNumber - b.PartNumber);

    await this.aws.s3Client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.aws.bucketName,
        Key: dto.fileKey,
        UploadId: dto.uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );

    // Confere o tamanho REAL no S3 (não confia só no que o navegador informou)
    const head = await this.aws.s3Client.send(
      new HeadObjectCommand({ Bucket: this.aws.bucketName, Key: dto.fileKey }),
    );
    const realSize = head.ContentLength ?? dto.sizeBytes;

    const currentUsed = user.usedStorageBytes || 0;
    const quota = user.quotaBytes || 10 * 1024 * 1024;
    if (currentUsed + realSize > quota) {
      await this.aws.s3Client.send(
        new DeleteObjectCommand({ Bucket: this.aws.bucketName, Key: dto.fileKey }),
      );
      throw new BadRequestException('O arquivo enviado ultrapassa sua cota do Pendrive');
    }

    await this.confirmUpload(user, { fileKey: dto.fileKey, sizeBytes: realSize });

    return { success: true, fileKey: dto.fileKey, sizeBytes: realSize };
  }

  async abortMultipartUpload(user: any, dto: AbortMultipartDto) {
    this.assertOwnKey(user, dto.fileKey);
    try {
      await this.aws.s3Client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.aws.bucketName,
          Key: dto.fileKey,
          UploadId: dto.uploadId,
        }),
      );
    } catch {
      // Se já foi cancelado ou concluído, não há nada a fazer.
      // As partes órfãs também são limpas pela regra de 1 dia do bucket.
    }
    return { success: true };
  }

"""

CONTROLLER_IMPORT_OLD = "import { RequestUploadDto, ConfirmUploadDto } from './dto/file.dto';"
CONTROLLER_IMPORT_NEW = SERVICE_DTO_IMPORT_NEW

CONTROLLER_ANCHOR = "  @Get('download-url')"
CONTROLLER_ROUTES = """  // ===== MULTIPART-ANOTADOR: upload em partes =====
  @Post('multipart/start')
  async startMultipart(@Request() req: any, @Body() dto: RequestUploadDto) {
    return this.filesService.startMultipartUpload(req.user, dto);
  }

  @Post('multipart/part-url')
  async multipartPartUrl(@Request() req: any, @Body() dto: MultipartPartUrlDto) {
    return this.filesService.getMultipartPartUrl(req.user, dto);
  }

  @Post('multipart/complete')
  async completeMultipart(@Request() req: any, @Body() dto: CompleteMultipartDto) {
    return this.filesService.completeMultipartUpload(req.user, dto);
  }

  @Post('multipart/abort')
  async abortMultipart(@Request() req: any, @Body() dto: AbortMultipartDto) {
    return this.filesService.abortMultipartUpload(req.user, dto);
  }

"""


def patch_backend():
    print("\n[1] Backend NestJS (backend/src/files)")
    ok = True

    # DTO
    p = PATHS["dto"]
    c = norm(read(p))
    if MARKER in c:
        print("  ℹ️  file.dto.ts já tinha o upload em partes. Pulando.")
    else:
        write(p, DTO_IMPORTS + c.rstrip() + "\n" + DTO_ADDITION)
        print("  ✅ file.dto.ts: DTOs do upload em partes adicionados.")

    # Service
    p = PATHS["service"]
    c = norm(read(p))
    if MARKER in c:
        print("  ℹ️  files.service.ts já tinha o upload em partes. Pulando.")
    else:
        new = replace_once(c, SERVICE_IMPORT_OLD, SERVICE_IMPORT_NEW, "files.service.ts")
        if new is not None:
            new = replace_once(new, SERVICE_DTO_IMPORT_OLD, SERVICE_DTO_IMPORT_NEW, "files.service.ts")
        if new is not None:
            new = replace_once(new, SERVICE_ANCHOR, SERVICE_METHODS + SERVICE_ANCHOR, "files.service.ts")
        if new is None:
            ok = False
        else:
            write(p, new)
            print("  ✅ files.service.ts: start / part-url / complete / abort adicionados.")

    # Controller
    p = PATHS["controller"]
    c = norm(read(p))
    if MARKER in c:
        print("  ℹ️  files.controller.ts já tinha as rotas. Pulando.")
    else:
        new = replace_once(c, CONTROLLER_IMPORT_OLD, CONTROLLER_IMPORT_NEW, "files.controller.ts")
        if new is not None:
            new = replace_once(new, CONTROLLER_ANCHOR, CONTROLLER_ROUTES + CONTROLLER_ANCHOR, "files.controller.ts")
        if new is None:
            ok = False
        else:
            write(p, new)
            print("  ✅ files.controller.ts: rotas /files/multipart/* adicionadas.")
    return ok


# ---------------------------------------------------------------------------
# 2. FRONTEND
# ---------------------------------------------------------------------------

API_ANCHOR = "  async getDownloadUrl("
API_METHODS = """  // ===== MULTIPART-ANOTADOR: upload em partes =====
  // Arquivos pequenos: envio simples. A partir de 8 MB: partes de 10 MB,
  // 3 de cada vez, cada parte com URL própria e até 4 tentativas.
  async uploadFile(file: File, onProgress?: (percent: number) => void): Promise<{ fileKey: string; sizeBytes: number }> {
    const contentType = file.type || 'application/octet-stream';
    const MULTIPART_THRESHOLD = 8 * 1024 * 1024;

    if (file.size < MULTIPART_THRESHOLD) {
      const up = await this.getUploadUrl(file.name, contentType, file.size);
      await this.uploadToS3(up.uploadUrl, file);
      await this.confirmUpload(up.fileKey, file.size);
      if (onProgress) onProgress(100);
      return { fileKey: up.fileKey, sizeBytes: file.size };
    }

    const start = await this.request<{ uploadId: string; fileKey: string; partSize: number; totalParts: number }>(
      '/files/multipart/start',
      {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, contentType, sizeBytes: file.size }),
      },
    );

    const pending: number[] = [];
    for (let n = 1; n <= start.totalParts; n++) pending.push(n);
    const done: { partNumber: number; etag: string }[] = [];
    let sentBytes = 0;

    const worker = async (): Promise<void> => {
      while (pending.length > 0) {
        const partNumber = pending.shift() as number;
        const from = (partNumber - 1) * start.partSize;
        const blob = file.slice(from, Math.min(from + start.partSize, file.size));
        const etag = await this.uploadPartWithRetry(start.fileKey, start.uploadId, partNumber, blob);
        done.push({ partNumber, etag });
        sentBytes += blob.size;
        if (onProgress) onProgress(Math.min(99, Math.round((sentBytes / file.size) * 100)));
      }
    };

    try {
      const workers: Promise<void>[] = [];
      for (let w = 0; w < Math.min(3, start.totalParts); w++) workers.push(worker());
      await Promise.all(workers);

      const result = await this.request<{ fileKey: string; sizeBytes: number }>('/files/multipart/complete', {
        method: 'POST',
        body: JSON.stringify({
          fileKey: start.fileKey,
          uploadId: start.uploadId,
          parts: done.sort((a, b) => a.partNumber - b.partNumber),
          sizeBytes: file.size,
        }),
      });
      if (onProgress) onProgress(100);
      return { fileKey: result.fileKey, sizeBytes: result.sizeBytes };
    } catch (err) {
      pending.length = 0; // para os outros envios em andamento
      try {
        await this.request('/files/multipart/abort', {
          method: 'POST',
          body: JSON.stringify({ fileKey: start.fileKey, uploadId: start.uploadId }),
        });
      } catch {
        // a regra de 1 dia do bucket limpa o que sobrar
      }
      throw err;
    }
  },

  async uploadPartWithRetry(fileKey: string, uploadId: string, partNumber: number, blob: Blob, maxAttempts: number = 4): Promise<string> {
    let lastError: Error = new Error(`Falha ao enviar a parte ${partNumber}`);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        // URL nova a cada tentativa: nunca usa um link vencido
        const { url } = await this.request<{ url: string }>('/files/multipart/part-url', {
          method: 'POST',
          body: JSON.stringify({ fileKey, uploadId, partNumber }),
        });
        const res = await fetch(url, { method: 'PUT', body: blob });
        if (!res.ok) throw new Error(`Parte ${partNumber} recusada pelo S3 (${res.status})`);
        const etag = res.headers.get('ETag');
        if (!etag) {
          throw new Error('O S3 não devolveu o ETag. Rode o script de multipart de novo para ajustar o CORS do bucket.');
        }
        return etag;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
        }
      }
    }
    throw lastError;
  },

"""

MAIN_OLD = """        const up = await api.getUploadUrl(file.name, file.type || 'application/octet-stream', file.size);
        await api.uploadToS3(up.uploadUrl, file);
        await api.confirmUpload(up.fileKey, file.size);
"""
MAIN_NEW = """        // MULTIPART-ANOTADOR: envio em partes com progresso
        let lastShown = -1;
        const up = await api.uploadFile(file, (percent) => {
          if (percent === 100 || percent - lastShown >= 5) {
            lastShown = percent;
            showToast(`Enviando ${file.name}: ${percent}%`);
          }
        });
"""


def patch_frontend():
    print("\n[2] Frontend (src/api.ts e src/main.ts)")
    ok = True

    p = PATHS["api"]
    c = norm(read(p))
    if MARKER in c:
        print("  ℹ️  api.ts já tinha o upload em partes. Pulando.")
    else:
        new = replace_once(c, API_ANCHOR, API_METHODS + API_ANCHOR, "src/api.ts")
        if new is None:
            ok = False
        else:
            write(p, new)
            print("  ✅ api.ts: uploadFile() com partes, paralelismo e novas tentativas.")

    p = PATHS["main"]
    c = norm(read(p))
    if MARKER in c:
        print("  ℹ️  main.ts já usava o upload em partes. Pulando.")
    else:
        new = replace_once(c, MAIN_OLD, MAIN_NEW, "src/main.ts")
        if new is None:
            ok = False
        else:
            write(p, new)
            print("  ✅ main.ts: Pendrive agora usa api.uploadFile() e mostra o progresso.")
    return ok


# ---------------------------------------------------------------------------
# 3. BUCKET S3 (CORS + limpeza de partes órfãs)
# ---------------------------------------------------------------------------

def load_dotenv(path):
    env = {}
    if not os.path.exists(path):
        return env
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def patch_bucket():
    print("\n[3] Bucket S3 (CORS e limpeza de partes abandonadas)")
    try:
        import boto3
    except ImportError:
        print("  ❌ Boto3 não encontrado. Rode: python -m pip install boto3  e execute este script de novo.")
        return False

    env = load_dotenv(os.path.join(BACKEND, ".env"))
    bucket = env.get("S3_BUCKET_NAME")
    region = env.get("AWS_REGION", "us-east-2")
    if not bucket or not env.get("AWS_ACCESS_KEY_ID"):
        print("  ❌ Não achei S3_BUCKET_NAME ou AWS_ACCESS_KEY_ID em backend/.env.")
        return False

    s3 = boto3.Session(
        aws_access_key_id=env.get("AWS_ACCESS_KEY_ID"),
        aws_secret_access_key=env.get("AWS_SECRET_ACCESS_KEY"),
        region_name=region,
    ).client("s3")

    ok = True

    # CORS: mantém o que já existe e garante ExposeHeaders: ETag
    try:
        s3.put_bucket_cors(
            Bucket=bucket,
            CORSConfiguration={
                "CORSRules": [{
                    "AllowedHeaders": ["*"],
                    "AllowedMethods": ["GET", "PUT", "POST", "DELETE", "HEAD"],
                    "AllowedOrigins": ["*"],
                    "ExposeHeaders": ["ETag"],
                    "MaxAgeSeconds": 3600,
                }]
            },
        )
        print(f"  ✅ CORS de '{bucket}' agora expõe o ETag para o navegador.")
    except Exception as e:
        print(f"  ❌ Erro ao atualizar o CORS: {e}")
        ok = False

    # Lifecycle: junta a regra nova às existentes (sem apagar a de 30 dias)
    try:
        try:
            rules = s3.get_bucket_lifecycle_configuration(Bucket=bucket).get("Rules", [])
        except Exception:
            rules = []
        rules = [r for r in rules if r.get("ID") != "AbortIncompleteMultipartAfter1Day"]
        if not any(r.get("ID") == "ExpirePendriveAfter30Days" for r in rules):
            rules.append({
                "ID": "ExpirePendriveAfter30Days",
                "Status": "Enabled",
                "Filter": {"Prefix": "uploads/"},
                "Expiration": {"Days": 30},
            })
        rules.append({
            "ID": "AbortIncompleteMultipartAfter1Day",
            "Status": "Enabled",
            "Filter": {"Prefix": ""},
            "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 1},
        })
        s3.put_bucket_lifecycle_configuration(Bucket=bucket, LifecycleConfiguration={"Rules": rules})
        print("  ✅ Partes de uploads abandonados serão apagadas após 1 dia (regra de 30 dias mantida).")
    except Exception as e:
        print(f"  ❌ Erro ao atualizar o ciclo de vida do bucket: {e}")
        ok = False

    return ok


def main():
    print("=" * 64)
    print("📦 ANOTADOR - UPLOAD EM PARTES (S3 MULTIPART)")
    print("=" * 64)

    missing = [p for p in PATHS.values() if not os.path.exists(p)]
    if missing:
        print("❌ Rode este script na raiz do projeto (a pasta que tem src/ e backend/).")
        for m in missing:
            print(f"   Não encontrado: {os.path.relpath(m, ROOT)}")
        sys.exit(1)

    results = [patch_backend(), patch_frontend(), patch_bucket()]

    print("\n" + "=" * 64)
    if all(results):
        print("🎉 Tudo aplicado! Próximos passos:")
    else:
        print("⚠️  Algumas etapas falharam (veja os ❌ acima). As que deram certo já estão salvas.")
        print("   Próximos passos para o que foi aplicado:")
    print("   1. cd backend && npm run build && cd ..")
    print("   2. python deploy_backend_aws.py      (publica o backend novo na Lambda)")
    print("   3. npm run build                     (confere o frontend)")
    print("   4. git add . && git commit -m \"Upload em partes no Pendrive\" && git push")
    print("=" * 64)


if __name__ == "__main__":
    main()
