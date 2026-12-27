package io.kimepop.keycloak;

import java.util.List;
import org.keycloak.models.ClientSessionContext;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.ProtocolMapperModel;
import org.keycloak.models.UserSessionModel;
import org.keycloak.protocol.oidc.mappers.AbstractOIDCProtocolMapper;
import org.keycloak.protocol.oidc.mappers.AmrProtocolMapper;
import org.keycloak.protocol.oidc.mappers.TokenIntrospectionTokenMapper;
import org.keycloak.provider.ProviderConfigProperty;
import org.keycloak.representations.AccessToken;

/** Re-evaluate the original client's completed authentication executions on introspection. */
public final class LiveAmr extends AbstractOIDCProtocolMapper implements TokenIntrospectionTokenMapper {
    private static final String ENABLED = "introspection.token.claim";

    @Override public String getId() { return "kimepop-live-amr"; }
    @Override public String getDisplayCategory() { return TOKEN_MAPPER_CATEGORY; }
    @Override public String getDisplayType() { return "Kimepop live authentication methods"; }
    @Override public String getHelpText() {
        return "Return current authentication method references from the issuing client session.";
    }
    @Override public List<ProviderConfigProperty> getConfigProperties() {
        return List.of(new ProviderConfigProperty(ENABLED, "Add to token introspection",
            "Include the current methods for this client. Configure the standard AMR mapper for signed tokens.",
            ProviderConfigProperty.BOOLEAN_TYPE, false));
    }

    @Override
    public AccessToken transformIntrospectionToken(AccessToken token, ProtocolMapperModel model,
            KeycloakSession session, UserSessionModel user, ClientSessionContext context) {
        if (model == null || !"true".equals(model.getConfig().get(ENABLED)) || user == null ||
                context == null || user.getId() == null || !user.getId().equals(token.getSessionId()) ||
                user.getUser() == null || !user.getUser().isEnabled()) return token;
        var client = context.getClientSession();
        if (client == null || client.getClient() == null || client.getUserSession() == null ||
                !user.getId().equals(client.getUserSession().getId()) ||
                !client.getClient().getClientId().equals(token.getIssuedFor())) return token;
        // Use the server's built-in collection logic, including its age
        // checks. Never copy values out of a bearer, a group or a user field.
        var policy = AmrProtocolMapper.create("Live authentication methods", true, false);
        return new AmrProtocolMapper().transformAccessToken(token, policy, session, user, context);
    }
}
