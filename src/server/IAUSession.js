/**
 * x_iau_app.IAUSession (Script Include, accessible from all application scopes)
 *
 * Global scripts may not ask whether a session impersonates somebody: isImpersonating() throws a
 * SecurityException there. The global helper needs the answer before it saves a submission or an
 * approval, so it asks here. This is all other scopes get from the app: it reads nothing else
 * and changes nothing.
 */
var IAUSession = Class.create();
IAUSession.prototype = {
    initialize: function() {},

    /** False only when ServiceNow clearly says so. An answer it does not give counts as true. */
    isImpersonating: function() {
        try {
            return String(gs.getSession().isImpersonating()) !== 'false';
        } catch (e) {
            return true;
        }
    },

    type: 'IAUSession'
};
