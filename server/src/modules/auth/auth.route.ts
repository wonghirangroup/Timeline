// server/src/modules/auth/auth.route.ts
import { FastifyInstance } from 'fastify'
import { loginSchema, refreshSchema } from './auth.schema'
import {
  findUserByEmail,
  findUserByUsername,
  verifyPassword,
  createAccessToken,
  createRefreshToken,
  verifyRefreshToken,
  findUserById,
  changeOwnPassword,
  consumeMagicLoginToken,
  peekMagicLoginNextPath,
} from './auth.service'
import { prisma } from '../../common/utils/prisma'
import { logActivity } from '../../common/utils/activityLog'
import { updateUser } from '../tenant/user.service'
import { getUserPermissions } from '../permissions/permission.service'
import { requestPasswordResetOtp, resetPasswordWithOtp, normalizeRecoveryEmail } from './password-reset.service'

export async function authRoutes(app: FastifyInstance) {

  // ── OAuth2 Password Flow (สำหรับ Swagger UI Authorize) ────────────
  app.post('/token', {
    schema: {
      tags: ['Auth'],
      summary: 'OAuth2 Password Flow — ใช้กับปุ่ม Authorize ใน Swagger',
      security: [],
      consumes: ['application/x-www-form-urlencoded'],
    },
  }, async (request: any, reply) => {
    const { username, password } = request.body
    const user = await findUserByEmail(username)
    if (!user || !user.is_active || !(await verifyPassword(password, user.password))) {
      reply.code(401)
      return { error: 'invalid_client', error_description: 'Invalid credentials' }
    }
    const access_token = createAccessToken(app, user)
    return { access_token, token_type: 'bearer', expires_in: 900 }
  })

  app.post('/login', {
    schema: {
      tags: ['Auth'],
      summary: 'Login ด้วย Username + Password',
      security: [],
      body: {
        type: 'object',
        properties: {
          username: { type: 'string' },
          password: { type: 'string' },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: {
              type: 'object',
              properties: {
                accessToken:  { type: 'string' },
                refreshToken: { type: 'string' },
                user: {
                  type: 'object',
                  properties: {
                    id:               { type: 'string' },
                    email:            { type: 'string' },
                    role:             { type: 'string' },
                    tenant_id:        { type: 'string', nullable: true },
                    enabled_features: { type: 'object', nullable: true, additionalProperties: true },
                  },
                },
              },
            },
          },
        },
      },
    },
  }, async (request: any, reply) => {
    const body = request.body ?? {}
    const parsed = loginSchema.safeParse(body)
    if (!parsed.success) {
      reply.code(400)
      return { success: false, error: { code: 'INVALID_PAYLOAD', message: 'กรุณากรอก username และ password' } }
    }

    const { username, password } = parsed.data
    const user = await findUserByUsername(username)
    if (!user || !user.is_active) {
      reply.code(401)
      return { success: false, error: { code: 'AUTH_FAILED', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' } }
    }

    const validPassword = await verifyPassword(password, user.password)
    if (!validPassword) {
      reply.code(401)
      return { success: false, error: { code: 'AUTH_FAILED', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' } }
    }

    const accessToken = createAccessToken(app, user)
    const refreshToken = createRefreshToken(app, user)

    if (user.role === 'SUPER_ADMIN') {
      logActivity({ action: 'SUPER_ADMIN_LOGIN', actorName: user.email, message: `${user.email} เข้าสู่ระบบ` })
    }

    return {
      success: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
          first_name: user.first_name,
          last_name: user.last_name,
          role: user.role,
          tenant_id: user.tenant_id,
          enabled_features: user.tenant?.enabled_features ?? null,
          must_change_password: user.must_change_password,
        },
        accessToken,
        refreshToken,
      },
    }
  })

  app.post('/refresh', {
    schema: {
      tags: ['Auth'],
      summary: 'ขอ Access Token ใหม่ด้วย Refresh Token',
      security: [],
      body: {
        type: 'object',
        required: ['refreshToken'],
        properties: {
          refreshToken: { type: 'string' },
        },
      },
    },
  }, async (request: any, reply) => {
    const parsed = refreshSchema.safeParse(request.body)
    if (!parsed.success) {
      reply.code(400)
      return { success: false, error: { code: 'INVALID_PAYLOAD', message: parsed.error.message } }
    }

    try {
      const payload = await verifyRefreshToken(app, parsed.data.refreshToken)
      const user = await findUserById(payload.id)
      if (!user || !user.is_active) {
        reply.code(401)
        return { success: false, error: { code: 'AUTH_FAILED', message: 'Invalid token' } }
      }
      const accessToken = createAccessToken(app, user)
      // ออก refresh token ใหม่ด้วย (อายุนับใหม่) — คนที่ใช้งานอยู่ต่อเนื่องจึงไม่ต้องล็อกอินใหม่ จะหลุดก็ต่อเมื่อไม่ได้เปิดเกิน JWT_REFRESH_EXPIRES (7 วัน)
      const refreshToken = createRefreshToken(app, user)
      return { success: true, data: { accessToken, refreshToken } }
    } catch (error: any) {
      reply.code(401)
      return { success: false, error: { code: 'AUTH_FAILED', message: error?.message || 'Invalid token' } }
    }
  })

  // ── Auto-login ครั้งเดียว (magic link) — จากลิงก์แจ้งเตือนไลน์ / ปุ่ม "สลับไปเว็บ
  // แอดมิน" ใน LIFF ─────────────────────────────────────────────────────────
  app.post('/magic-login', {
    schema: {
      tags: ['Auth'],
      summary: 'ล็อกอินอัตโนมัติด้วย token ครั้งเดียว (จากลิงก์แจ้งเตือนไลน์/สลับจาก LIFF)',
      security: [],
      body: { type: 'object', required: ['token'], properties: { token: { type: 'string', minLength: 1 } } },
    },
  }, async (req: any, reply) => {
    const result = await consumeMagicLoginToken(req.body.token)
    if (!result) {
      reply.code(401)
      return { success: false, error: { code: 'INVALID_TOKEN', message: 'ลิงก์หมดอายุหรือถูกใช้ไปแล้ว กรุณาล็อกอินใหม่' } }
    }
    const { user, next_path } = result
    if (user.role === 'SUPER_ADMIN') {
      reply.code(403)
      return { success: false, error: { code: 'FORBIDDEN', message: 'บัญชี Super Admin ต้องเข้าสู่ระบบผ่านพอร์ทัลแยกต่างหาก' } }
    }
    const accessToken = createAccessToken(app, user)
    const refreshToken = createRefreshToken(app, user)
    return {
      success: true,
      data: {
        user: {
          id: user.id, email: user.email, first_name: user.first_name, last_name: user.last_name,
          role: user.role, tenant_id: user.tenant_id,
          enabled_features: (user as any).tenant?.enabled_features ?? null,
          must_change_password: user.must_change_password,
        },
        accessToken, refreshToken, next_path,
      },
    }
  })

  // ── ดูปลายทางของ magic-login token เฉยๆ (ไม่บริโภค token) — สำหรับกรณีกดลิงก์
  // แจ้งเตือนไลน์เก่าซ้ำที่ token ตัวนั้นถูกใช้/หมดอายุไปแล้ว แต่เครื่องนี้ยังมี
  // session แอดมินที่ล็อกอินอยู่จริง (ต้องมี Bearer token ที่ valid ก่อนถึงเรียกได้)
  app.get('/magic-login-peek', {
    schema: {
      tags: ['Auth'],
      summary: 'ดูปลายทาง (next_path) ของ magic-login token โดยไม่ต้องบริโภค token — ต้องล็อกอินอยู่แล้ว',
      security: [{ oauth2: [] }],
      querystring: { type: 'object', required: ['token'], properties: { token: { type: 'string', minLength: 1 } } },
    },
  }, async (request: any, reply) => {
    try {
      await request.jwtVerify()
      const next_path = await peekMagicLoginNextPath(request.query.token)
      return { success: true, data: { next_path } }
    } catch (err) {
      reply.code(401)
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }
    }
  })

  app.get('/me', {
    schema: {
      tags: ['Auth'],
      summary: 'ดูข้อมูล user ปัจจุบัน (ต้องมี Bearer Token) — enabled_features อ่านสดจาก DB ทุกครั้ง',
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  }, async (request: any, reply) => {
    try {
      await request.jwtVerify()
      let enabled_features: unknown = null
      if (request.user.tenant_id) {
        const tenant = await prisma.tenant.findUnique({
          where: { id: request.user.tenant_id },
          select: { enabled_features: true },
        })
        enabled_features = tenant?.enabled_features ?? null
      }
      // อ่านสดจาก DB — ต้องอัปเดตทันทีหลังผู้ใช้เปลี่ยนรหัส/ชื่อ (JWT ไม่ได้ refresh)
      const fresh = await prisma.user.findUnique({
        where: { id: request.user.id },
        select: { must_change_password: true, is_active: true, first_name: true, last_name: true, email: true, recovery_email: true, is_root_admin: true, photo_url: true, linked_employee: { select: { photo_url: true } } },
      })
      // สิทธิ์แบบละเอียดของบัญชีตัวเอง — เตรียมไว้ให้ frontend เก็บล่วงหน้า
      // (Phase 1 ยังไม่มีหน้าไหนใช้ซ่อน/แสดงปุ่มจากค่านี้จริง ดู brain log v187)
      const permissions = request.user.tenant_id
        ? await getUserPermissions(request.user.tenant_id, request.user.id)
        : null
      return {
        success: true,
        data: {
          ...request.user,
          email: fresh?.email ?? request.user.email,
          first_name: fresh?.first_name ?? null,
          last_name: fresh?.last_name ?? null,
          recovery_email: fresh?.recovery_email ?? null,
          // รูปที่ตั้งเองก่อน → ไม่มีก็ใช้รูปโปรไฟล์ของพนักงานที่ผูกบัญชีไว้ (ตัวเดียวกับที่เห็นในแอปมือถือ)
          photo_url: fresh?.photo_url ?? fresh?.linked_employee?.photo_url ?? null,
          own_photo: !!fresh?.photo_url,
          enabled_features,
          must_change_password: fresh?.must_change_password ?? false,
          is_root_admin: fresh?.is_root_admin ?? false,
          permissions,
        },
      }
    } catch (err) {
      reply.code(401)
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }
    }
  })

  // ── ลืมรหัสผ่าน: ขอ OTP ทางอีเมล / ตั้งรหัสใหม่ด้วย OTP (Resend) ──────────────
  app.post('/forgot-password', {
    schema: {
      tags: ['Auth'],
      summary: 'ขอรหัส OTP ตั้งรหัสผ่านใหม่ส่งทางอีเมล (ตอบเหมือนกันเสมอไม่ว่ามีบัญชีหรือไม่)',
      security: [],
      body: { type: 'object', required: ['username'], properties: { username: { type: 'string', minLength: 3, maxLength: 191 } } },
    },
  }, async (request: any, reply) => {
    const { configured } = await requestPasswordResetOtp(String(request.body.username))
    if (!configured) { reply.code(503); return { success: false, error: { code: 'EMAIL_NOT_CONFIGURED', message: 'ระบบยังไม่ได้ตั้งค่าการส่งอีเมล กรุณาติดต่อผู้ดูแลระบบ' } } }
    return { success: true, message: 'ถ้าอีเมลนี้มีอยู่ในระบบ เราได้ส่งรหัส OTP ไปให้แล้ว (ใช้ได้ 10 นาที)' }
  })

  app.post('/reset-password', {
    schema: {
      tags: ['Auth'],
      summary: 'ตั้งรหัสผ่านใหม่ด้วยรหัส OTP จากอีเมล',
      security: [],
      body: {
        type: 'object', required: ['username', 'otp', 'new_password'],
        properties: {
          username: { type: 'string', minLength: 3, maxLength: 191 },
          otp: { type: 'string', pattern: '^[0-9]{6}$' },
          new_password: { type: 'string', minLength: 8, maxLength: 100 },
        },
      },
    },
  }, async (request: any, reply) => {
    try {
      await resetPasswordWithOtp(String(request.body.username), request.body.otp, request.body.new_password)
      return { success: true, message: 'ตั้งรหัสผ่านใหม่สำเร็จ — เข้าสู่ระบบด้วยรหัสใหม่ได้เลย' }
    } catch (e: any) {
      if (e?.message === 'INVALID_OTP') { reply.code(400); return { success: false, error: { code: 'INVALID_OTP', message: 'รหัส OTP ไม่ถูกต้อง หมดอายุ หรือถูกใช้ไปแล้ว — ขอรหัสใหม่อีกครั้ง' } } }
      throw e
    }
  })

  // ── เปลี่ยนรหัสผ่านของตัวเอง ──────────────────────────────────────
  app.post('/change-password', {
    schema: {
      tags: ['Auth'],
      summary: 'เปลี่ยนรหัสผ่านของผู้ใช้ที่ล็อกอินอยู่ (ยืนยันรหัสเดิม)',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['current_password', 'new_password'],
        properties: {
          current_password: { type: 'string', minLength: 1 },
          new_password:     { type: 'string', minLength: 6 },
        },
      },
    },
  }, async (request: any, reply) => {
    try {
      await request.jwtVerify()
      await changeOwnPassword(request.user.id, request.body.current_password, request.body.new_password)
      return { success: true, message: 'เปลี่ยนรหัสผ่านสำเร็จ' }
    } catch (err: any) {
      if (err?.message === 'WRONG_PASSWORD') { reply.code(400); return { success: false, error: { code: 'WRONG_PASSWORD', message: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' } } }
      if (err?.message === 'NOT_FOUND')      { reply.code(404); return { success: false, error: { code: 'NOT_FOUND', message: 'ไม่พบผู้ใช้' } } }
      reply.code(401); return { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }
    }
  })

  // ── แก้ไขชื่อที่แสดงของตัวเอง ──────────────────────────────────────
  app.post('/update-profile', {
    schema: {
      tags: ['Auth'],
      summary: 'แก้ไขชื่อที่แสดง (first_name/last_name) ของผู้ใช้ที่ล็อกอินอยู่',
      security: [{ oauth2: [] }],
      body: {
        type: 'object',
        required: ['first_name'],
        properties: {
          first_name: { type: 'string', minLength: 1, maxLength: 100 },
          last_name:  { type: 'string', maxLength: 100 },
          recovery_email: { type: 'string', maxLength: 191, description: 'อีเมลรับ OTP ลืมรหัสผ่าน — ส่งสตริงว่างเพื่อลบ (ไม่ส่ง = ไม่เปลี่ยน)' },
          photo_url: { type: ['string', 'null'], maxLength: 1000, description: 'URL รูปโปรไฟล์ — null/ว่าง = ลบรูปที่ตั้งเอง (ไม่ส่ง = ไม่เปลี่ยน)' },
        },
      },
    },
  }, async (request: any, reply) => {
    try {
      await request.jwtVerify()
      const first_name = String(request.body.first_name ?? '').trim()
      const last_name  = String(request.body.last_name ?? '').trim()
      if (!first_name) {
        reply.code(400)
        return { success: false, error: { code: 'INVALID_PAYLOAD', message: 'กรุณากรอกชื่อ' } }
      }
      const patch: { first_name: string; last_name: string; recovery_email?: string | null; photo_url?: string | null } = { first_name, last_name }
      if (request.body.photo_url !== undefined) {
        const u = request.body.photo_url ? String(request.body.photo_url).trim() : null
        if (u && !/^https:\/\//i.test(u)) { reply.code(400); return { success: false, error: { code: 'INVALID_URL', message: 'ลิงก์รูปต้องขึ้นต้นด้วย https://' } } }
        patch.photo_url = u
      }
      if (request.body.recovery_email !== undefined) {
        try { patch.recovery_email = normalizeRecoveryEmail(request.body.recovery_email) }
        catch { reply.code(400); return { success: false, error: { code: 'INVALID_EMAIL', message: 'รูปแบบอีเมลไม่ถูกต้อง' } } }
      }
      await updateUser(request.user.tenant_id, request.user.id, patch)
      return { success: true, data: { first_name, last_name, recovery_email: patch.recovery_email } }
    } catch (err: any) {
      reply.code(401)
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid token' } }
    }
  })
}
