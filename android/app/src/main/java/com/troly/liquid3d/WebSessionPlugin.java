package com.troly.liquid3d;

import android.app.Activity;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;

@CapacitorPlugin(name = "WebSession")
public class WebSessionPlugin extends Plugin {

    @PluginMethod
    public void openUrl(PluginCall call) {
        Activity act = getActivity();
        String url = call.getString("url", "");
        if (!(act instanceof MainActivity) || url == null || url.trim().isEmpty()) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        PersistentWebViewManager.openUrl((MainActivity) act, url.trim());
        call.resolve(new JSObject().put("ok", true).put("url", url.trim()));
    }

    @PluginMethod
    public void setBounds(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        float left = floatArg(call, "left", 0f);
        float top = floatArg(call, "top", 0f);
        float width = floatArg(call, "width", 0f);
        float height = floatArg(call, "height", 0f);
        float vw = floatArg(call, "viewportWidth", 0f);
        float vh = floatArg(call, "viewportHeight", 0f);
        boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", true));

        PersistentWebViewManager.setBounds((MainActivity) act, left, top, width, height, vw, vh, visible);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setVisible(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", false));
        PersistentWebViewManager.setVisible((MainActivity) act, visible);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void goBack(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        boolean ok = PersistentWebViewManager.goBack((MainActivity) act);
        call.resolve(new JSObject().put("ok", ok));
    }

    @PluginMethod
    public void goForward(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        PersistentWebViewManager.goForward((MainActivity) act);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void reload(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        PersistentWebViewManager.reload((MainActivity) act);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void flushCookies(PluginCall call) {
        PersistentWebViewManager.flushCookies();
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void getSavedAccounts(PluginCall call) {
        List<WebAccountStatus> items = PersistentWebViewManager.getSavedAccountsSummary(getContext());
        JSArray arr = new JSArray();
        int activeCount = 0;
        int totalCookies = 0;
        for (WebAccountStatus st : items) {
            JSObject obj = new JSObject();
            obj.put("id", st.getId());
            obj.put("name", st.getName());
            obj.put("domain", st.getDomain());
            obj.put("loginUrl", st.getLoginUrl());
            obj.put("loggedIn", st.getLoggedIn());
            obj.put("hasAnyCookie", st.getHasAnyCookie());
            obj.put("cookieCount", st.getCookieCount());
            if (st.getLoggedIn()) activeCount++;
            totalCookies += st.getCookieCount();
            arr.put(obj);
        }
        JSObject ret = new JSObject();
        ret.put("accounts", arr);
        ret.put("activeCount", activeCount);
        ret.put("totalCookies", totalCookies);
        call.resolve(ret);
    }

    @PluginMethod
    public void logoutAllAccounts(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        PersistentWebViewManager.logoutAllAccounts((MainActivity) act, () ->
            call.resolve(new JSObject().put("ok", true))
        );
    }

    private float floatArg(PluginCall call, String key, float defVal) {
        Double d = call.getDouble(key);
        return d != null ? d.floatValue() : defVal;
    }
}
