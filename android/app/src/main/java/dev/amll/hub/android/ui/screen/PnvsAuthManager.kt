package dev.amll.hub.android.ui.screen

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.util.Log
import android.util.TypedValue
import com.mobile.auth.gatewayauth.AuthUIConfig
import com.mobile.auth.gatewayauth.AuthUIControlClickListener
import com.mobile.auth.gatewayauth.PhoneNumberAuthHelper
import com.mobile.auth.gatewayauth.PreLoginResultListener
import com.mobile.auth.gatewayauth.ResultCode
import com.mobile.auth.gatewayauth.TokenResultListener
import com.mobile.auth.gatewayauth.model.TokenRet
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.amll.hub.android.BuildConfig
import dev.amll.hub.android.R
import javax.inject.Inject
import javax.inject.Singleton

/** 运营商 vendor（CM/CU/CT）→ 展示名 */
fun carrierDisplayName(vendor: String): String? = when (vendor.trim().uppercase()) {
    "CM" -> "中国移动"
    "CU" -> "中国联通"
    "CT" -> "中国电信"
    else -> null
}

/**
 * 阿里云号码认证 Android SDK 的薄封装。
 *
 * 流程：setAuthSDKInfo → 预取号判断本机号码可用性 → getLoginToken 拉起授权页。
 * 授权页的「其他登录方式」由 SDK 默认控件提供，点击后关闭授权页并回退到表单。
 */
@Singleton
class PnvsAuthManager @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    /** 未配置 Android 方案密钥时整个功能关闭 */
    val enabled: Boolean get() = BuildConfig.PNVS_AUTH_SECRET.isNotBlank()

    private var helper: PhoneNumberAuthHelper? = null
    private var configured = false
    private var settled = false

    /** 预取号时拿到的运营商（CM/CU/CT），用于授权页口号与站内归属文案 */
    private var detectedVendor: String = ""

    private fun helper(): PhoneNumberAuthHelper? {
        if (!enabled) {
            Log.w(TAG, "一键登录未启用：构建时未提供 AMLL_PNVS_SECRET")
            return null
        }
        helper?.let { return it }

        val instance = PhoneNumberAuthHelper.getInstance(
            context,
            object : TokenResultListener {
                override fun onTokenSuccess(s: String) = Unit
                override fun onTokenFailed(s: String) = Unit
            },
        )
        if (!configured) {
            instance.setAuthSDKInfo(BuildConfig.PNVS_AUTH_SECRET)
            runCatching { instance.reporter.setLoggerEnable(BuildConfig.DEBUG) }
            configured = true
        }
        helper = instance
        return instance
    }

    /** 预取号：成功说明当前网络能识别本机号码，才展示一键登录页 */
    fun prefetch(onResult: (available: Boolean, vendor: String) -> Unit) {
        val h = helper()
        if (h == null) {
            onResult(false, "")
            return
        }
        runCatching {
            h.accelerateLoginPage(
                3000,
                object : PreLoginResultListener {
                    override fun onTokenSuccess(vendor: String) {
                        detectedVendor = vendor
                        onResult(true, vendor)
                    }

                    override fun onTokenFailed(vendor: String, errorMsg: String) {
                        Log.w(TAG, "预取号失败 vendor=$vendor msg=$errorMsg")
                        onResult(false, "")
                    }
                },
            )
        }.onFailure { onResult(false, "") }
    }

    /** 拉起授权页；成功回调运营商 token，取消/切换则回调 onSwitch */
    fun login(
        activity: Activity,
        onToken: (String) -> Unit,
        onSwitch: () -> Unit,
        onError: (String) -> Unit,
    ) {
        val h = helper()
        if (h == null) {
            onError("当前设备不支持本机号码一键登录")
            return
        }

        settled = false
        h.setAuthListener(
            object : TokenResultListener {
                override fun onTokenSuccess(s: String) {
                    val ret = runCatching { TokenRet.fromJson(s) }.getOrNull() ?: return
                    if (ret.code == ResultCode.CODE_SUCCESS && !ret.token.isNullOrBlank()) {
                        if (settled) return
                        settled = true
                        runCatching { h.quitLoginPage() }
                        onToken(ret.token)
                    }
                }

                override fun onTokenFailed(s: String) {
                    if (settled) return
                    val ret = runCatching { TokenRet.fromJson(s) }.getOrNull()
                    when (ret?.code) {
                        ResultCode.CODE_ERROR_USER_SWITCH,
                        ResultCode.CODE_ERROR_USER_CANCEL,
                        ResultCode.CODE_ERROR_USER_CONTROL_CANCEL_BYBTN,
                        ResultCode.CODE_ERROR_USER_CONTROL_CANCEL_BYKEY,
                        -> {
                            settled = true
                            runCatching { h.quitLoginPage() }
                            onSwitch()
                        }

                        ResultCode.CODE_START_AUTHPAGE_SUCCESS -> Unit
                        else -> {
                            Log.w(TAG, "授权页登录失败 code=${ret?.code} msg=${ret?.msg}")
                            settled = true
                            onError(ret?.msg ?: "一键登录失败，请使用其他方式登录")
                        }
                    }
                }
            },
        )

        // 默认「其他登录方式」点击后 SDK 会关闭授权页，这里同步把 UI 切回表单
        h.setUIClickListener(
            object : AuthUIControlClickListener {
                override fun onClick(code: String, context: Context, jsonString: String) {
                    when (code) {
                        ResultCode.CODE_ERROR_USER_SWITCH,
                        ResultCode.CODE_ERROR_USER_CANCEL,
                        ResultCode.CODE_ERROR_USER_CONTROL_CANCEL_BYBTN,
                        ResultCode.CODE_ERROR_USER_CONTROL_CANCEL_BYKEY,
                        -> {
                            if (!settled) {
                                settled = true
                                runCatching { h.quitLoginPage() }
                                onSwitch()
                            }
                        }
                    }
                }
            },
        )

        h.setAuthUIConfig(buildUiConfig())
        h.getLoginToken(activity, 5000)
    }

    /** 授权页样式对齐网页端：圆角 Logo + AMLL Hub 品牌图、品牌色按钮、运营商口号 */
    private fun buildUiConfig(): AuthUIConfig {
        val brand = context.getColor(R.color.brand_primary)
        val builder = AuthUIConfig.Builder()
            .setPrivacyBefore("我已阅读并同意")
            .setAppPrivacyOne("《用户协议》", "$BRAND_BASE/terms")
            .setAppPrivacyTwo("《隐私政策》", "$BRAND_BASE/privacy")
            .setPrivacyOperatorIndex(2)
            .setPrivacyState(false)
            .setPrivacyTextSize(13)
            // 协议链接跟随品牌色，与网页端一致
            .setPrivacyOneColor(brand)
            .setPrivacyTwoColor(brand)
            .setPrivacyOperatorColor(brand)
            .setNavHidden(false)
            .setNavReturnHidden(false)
            .setLogoHidden(false)
            .setNumberSizeDp(26)
            .setLogBtnText("一键登录")
            .setLogBtnTextSizeDp(16)
            .setLogBtnHeight(48)
            .setLogBtnMarginLeftAndRight(24)
            .setLogBtnBackgroundPath("pnvs_login_btn_bg")
            .setSwitchAccHidden(false)
            .setSwitchAccText("其他登录方式")
            .setDialogBottom(false)
            .setScreenOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT)

        brandLogo()?.let {
            builder.setLogoImgDrawable(it.drawable)
            builder.setLogoWidth(it.widthDp)
            builder.setLogoHeight(it.heightDp)
        }

        // SDK 默认口号是「xx提供认证服务」，这里按网页端文案补齐「本机号码」
        carrierDisplayName(detectedVendor)?.let {
            builder.setSloganText("${it}提供本机号码认证服务")
        }

        return builder.create()
    }

    private data class BrandLogo(val drawable: Drawable, val widthDp: Int, val heightDp: Int)

    /**
     * 运营商授权页只支持一张 Logo 图，这里把「圆角 Logo + AMLL Hub」画成一张位图，
     * 视觉效果与站内登录页、网页授权页保持一致。
     */
    private fun brandLogo(): BrandLogo? {
        val logo = BitmapFactory.decodeResource(context.resources, R.drawable.ic_launcher_logo) ?: return null
        val dm = context.resources.displayMetrics
        val logoPx = (BRAND_LOGO_DP * dm.density).toInt().coerceAtLeast(1)
        val gapPx = (10 * dm.density).toInt()

        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#1D1D1F")
            textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 20f, dm)
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        val text = "AMLL Hub"
        val widthPx = logoPx + gapPx + paint.measureText(text).toInt() + 2
        val heightPx = logoPx

        val bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val scaledLogo = Bitmap.createScaledBitmap(logo, logoPx, logoPx, true)
        canvas.drawBitmap(scaledLogo, 0f, 0f, null)
        val metrics = paint.fontMetrics
        val baseline = heightPx / 2f - (metrics.ascent + metrics.descent) / 2f
        canvas.drawText(text, (logoPx + gapPx).toFloat(), baseline, paint)
        bitmap.density = dm.densityDpi

        return BrandLogo(
            drawable = BitmapDrawable(context.resources, bitmap),
            widthDp = (widthPx / dm.density).toInt(),
            heightDp = (heightPx / dm.density).toInt(),
        )
    }

    companion object {
        private const val TAG = "PnvsAuth"
        private const val BRAND_BASE = "https://beta.amllhub.bikonoo.com"
        private const val BRAND_LOGO_DP = 48
    }
}
