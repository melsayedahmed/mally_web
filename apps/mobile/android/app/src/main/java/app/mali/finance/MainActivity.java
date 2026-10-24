package app.mali.finance;

import android.os.Bundle;
import app.mali.finance.widget.QuickEntryWidgetPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugin (the home-screen widget) is registered before the bridge starts.
        registerPlugin(QuickEntryWidgetPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
