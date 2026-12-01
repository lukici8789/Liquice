package com.liquice.pool;

import android.webkit.ConsoleMessage;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

public class LiquiceWebChromeClient extends BridgeWebChromeClient {
    public LiquiceWebChromeClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public boolean onConsoleMessage(ConsoleMessage message) {
        if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
            LiquiceLog.error(
                "WebView console error at " + message.sourceId() + ":" + message.lineNumber()
                    + " - " + message.message()
            );
        } else if (message.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
            LiquiceLog.warn(
                "WebView console warning at " + message.sourceId() + ":" + message.lineNumber()
                    + " - " + message.message()
            );
        }
        return true;
    }
}
