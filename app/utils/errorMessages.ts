/**
 * Error Message Mapper
 * Converts technical errors to user-friendly messages (Thai)
 */

import type { AuthFailure } from './authFailure'
import type { SessionNotice } from './authSession'

export interface ErrorInfo {
  title: string
  message: string
  showRequestAccess: boolean
}

export const mapErrorMessage = (error: unknown): ErrorInfo => {
  const errorMessage = getErrorMessage(error, '')

  // User not found in system
  if (errorMessage.includes('not found in system')) {
    return {
      title: 'ไม่พบบัญชีในระบบ',
      message:
        'โปรดติดต่อผู้ดูแลระบบเพื่อขอสิทธิ์เข้าถึง',
      showRequestAccess: true
    }
  }

  // Firebase auth errors
  if (errorMessage.includes('cancelled')) {
    return {
      title: 'ยกเลิกการลงชื่อเข้า',
      message: 'คุณยกเลิกการลงชื่อเข้าใช้ โปรดลองอีกครั้ง',
      showRequestAccess: false
    }
  }

  if (errorMessage.includes('popup-closed-by-user')) {
    return {
      title: 'ยกเลิกการลงชื่อเข้า',
      message: 'หน้าต่างลงชื่อเข้าถูกปิดแล้ว โปรดลองอีกครั้ง',
      showRequestAccess: false
    }
  }

  if (errorMessage.includes('popup-blocked')) {
    return {
      title: 'การลงชื่อเข้าถูกบล็อก',
      message: 'เบราว์เซอร์ของคุณบล็อกหน้าต่างป๊อปอัป โปรดอนุญาตป๊อปอัปและลองอีกครั้ง',
      showRequestAccess: false
    }
  }

  if (getErrorCode(error) === 'auth/popup-closed-by-user' || errorMessage.includes('cross-origin') || errorMessage.includes('window.close')) {
    return {
      title: 'การลงชื่อเข้าถูกขัดจังหวะ',
      message: 'เบราว์เซอร์บล็อกหน้าต่าง Google Sign-In โปรดลองอีกครั้ง',
      showRequestAccess: false
    }
  }

  // Inactive / deactivated account
  if (errorMessage.includes('ถูกปิดใช้งาน') || errorMessage.includes('isActive') || errorMessage.includes('deactivated')) {
    return {
      title: 'บัญชีถูกระงับ',
      message: 'บัญชีของคุณถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ',
      showRequestAccess: false
    }
  }

  if (errorMessage.includes('network')) {
    return {
      title: 'ข้อผิดพลาดของเครือข่าย',
      message: 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ได้ โปรดตรวจสอบการเชื่อมต่ออินเทอร์เน็ตและลองอีกครั้ง',
      showRequestAccess: false
    }
  }

  if (errorMessage.includes('permission')) {
    return {
      title: 'สิทธิ์การเข้าถึงถูกปฏิเสธ',
      message:
        'คุณไม่มีสิทธิ์ในการเข้าถึงระบบนี้ โปรดติดต่อผู้ดูแลระบบของคุณ',
      showRequestAccess: true
    }
  }

  // Default error
  return {
    title: 'การลงชื่อเข้าล้มเหลว',
    message: 'เกิดข้อผิดพลาดที่ไม่คาดคิด โปรดลองอีกครั้งหรือติดต่อฝ่ายสนับสนุน',
    showRequestAccess: true
  }
}

/**
 * What a session notice says. The words come from here only — never from the
 * URL or a server message.
 */
export const SESSION_NOTICES: Record<SessionNotice, ErrorInfo> = {
  'session': {
    title: 'เซสชันสิ้นสุดแล้ว',
    message: 'กรุณาลงชื่อเข้าอีกครั้ง',
    showRequestAccess: false
  },
  'revoked': {
    title: 'เซสชันถูกยกเลิก',
    message: 'เซสชันนี้ถูกยกเลิกแล้ว กรุณาลงชื่อเข้าอีกครั้ง',
    showRequestAccess: false
  },
  'disabled': {
    title: 'บัญชีถูกปิดใช้งาน',
    message: 'บัญชีของคุณถูกปิดใช้งาน กรุณาติดต่อผู้ดูแลระบบ',
    showRequestAccess: false
  },
  'account-changed': {
    title: 'บัญชีเปลี่ยน',
    message: 'มีการลงชื่อเข้าด้วยบัญชีอื่นในเบราว์เซอร์นี้',
    showRequestAccess: false
  },
  'not-registered': {
    title: 'ไม่พบบัญชีในระบบ',
    message: 'บัญชี Google นี้ยังไม่มีสิทธิ์เข้าใช้งาน โปรดติดต่อผู้ดูแลระบบเพื่อขอสิทธิ์เข้าถึง',
    showRequestAccess: true
  },
  'unavailable': {
    title: 'ตรวจสอบบัญชีไม่ได้ชั่วคราว',
    message: 'ยังตรวจสอบบัญชีของคุณไม่ได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง',
    showRequestAccess: false
  },
  'accept-unresolved': {
    title: 'ยังยืนยันผลไม่ได้',
    message: 'ยังยืนยันผลการรับคำเชิญไม่ได้ กรุณารอสักครู่แล้วตรวจอีกครั้ง',
    showRequestAccess: false
  },
  'sign-out-pending': {
    title: 'ยังออกจากระบบไม่สำเร็จ',
    message: 'ยังออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง หากใช้เครื่องร่วมกับผู้อื่น อย่าส่งต่อเครื่องจนกว่าจะออกจากระบบสำเร็จ',
    showRequestAccess: false
  }
}

/** Why the report could not be opened. A 404 is either of two things the server does not tell apart. */
export const embedFailureMessage = (failure: AuthFailure): string => {
  switch (failure.kind) {
    case 'not-found': return 'ไม่พบแดชบอร์ด หรือยังไม่ได้ตั้งค่า URL ของรายงาน'
    case 'forbidden': return 'บัญชีของคุณไม่มีสิทธิ์เปิดรายงานนี้'
    case 'unauthorized': return 'ยืนยันตัวตนไม่สำเร็จ กรุณาลองอีกครั้ง หากยังไม่ได้ให้ออกจากระบบแล้วลงชื่อเข้าใหม่'
    case 'no-token':
    case 'unavailable': return 'ตรวจสอบสิทธิ์ไม่ได้ชั่วคราว กรุณาตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง'
    case 'other': return 'เปิดรายงานไม่สำเร็จ กรุณาลองอีกครั้ง'
  }
}

export const getDefaultErrorMessage = (): ErrorInfo => {
  return {
    title: 'ข้อผิดพลาด',
    message: 'เกิดข้อผิดพลาด โปรดลองอีกครั้ง',
    showRequestAccess: false
  }
}
