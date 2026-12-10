package org.javacam.config;

import java.io.IOException;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;

@Configuration
class SecurityConfiguration {
    @Bean PasswordEncoder passwordEncoder() { return new BCryptPasswordEncoder(); }

    @Bean
    SecurityFilterChain apiSecurity(HttpSecurity http, @Value("${management.server.port}") int managementPort) throws Exception {
        return http
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers(req -> req.getLocalPort() == managementPort && "GET".equals(req.getMethod()) &&
                                (req.getRequestURI().equals("/actuator/prometheus") || req.getRequestURI().equals("/actuator/health/readiness")
                                || req.getRequestURI().equals("/actuator/health/liveness"))).permitAll()
                        .dispatcherTypeMatchers(jakarta.servlet.DispatcherType.ERROR).permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/session", "/api/status").permitAll()
                        .requestMatchers(HttpMethod.HEAD, "/api/status").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/session/register", "/api/session/login").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/reading-history").authenticated()
                        .requestMatchers(HttpMethod.PATCH, "/api/reading-history/*").authenticated()
                        .requestMatchers(HttpMethod.DELETE, "/api/reading-history/*").authenticated()
                        .requestMatchers("/api/reading-records/**", "/api/jobs/*/chats", "/api/jobs/*/chats/**").authenticated()
                        .requestMatchers("/api/personal-workbenches", "/api/personal-workbenches/**").authenticated()
                        .requestMatchers(HttpMethod.POST,"/api/jobs/*/figures/*/analysis").authenticated()
                        .requestMatchers(HttpMethod.GET, "/api/sample.pdf", "/api/jobs", "/api/jobs/**",
                                "/api/taxonomy","/api/topics/*/surveys","/api/surveys","/api/surveys/detail","/api/search",
                                "/api/references","/api/references/groups","/api/references/cited-by",
                                "/api/catalog/citations","/api/catalog/citations/*/surveys",
                                "/api/catalog/legacy/index","/api/catalog/legacy/taxonomy","/api/catalog/topic-aliases").authenticated()
                        .requestMatchers(HttpMethod.HEAD, "/api/**").authenticated()
                        .requestMatchers(HttpMethod.POST, "/api/papers/read", "/api/jobs", "/api/jobs/*/retry", "/api/jobs/*/reading-history",
                                "/api/jobs/*/summary", "/api/jobs/*/questions", "/api/jobs/*/translation",
                                "/api/jobs/*/survey-map", "/api/jobs/*/architecture-reading", "/api/jobs/*/evolution-notes").authenticated()
                        .anyRequest().denyAll())
                .formLogin(form -> form.loginPage("/").loginProcessingUrl("/api/session/login")
                        .successHandler((req,res,auth) -> res.setStatus(204))
                        .failureHandler((req,res,err) -> res.setStatus(401)))
                .logout(logout -> logout.logoutUrl("/api/session/logout").deleteCookies("JSESSIONID")
                        .logoutSuccessHandler((req,res,auth) -> res.setStatus(204)))
                .requestCache(cache -> cache.disable())
                .exceptionHandling(errors -> errors.authenticationEntryPoint((req,res,err) -> denied(res,401))
                        .accessDeniedHandler((req,res,err) -> {
                            // CSRF runs before authorization. Expired sessions still need a sign-in response.
                            var auth = SecurityContextHolder.getContext().getAuthentication();
                            boolean guest = auth == null || auth instanceof AnonymousAuthenticationToken;
                            boolean credentials = req.getRequestURI().equals("/api/session/register") ||
                                    req.getRequestURI().equals("/api/session/login");
                            denied(res, guest && !credentials ? 401 : 403);
                        }))
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.IF_REQUIRED))
                .build();
    }

    private static void denied(HttpServletResponse reply, int status) throws IOException {
        reply.setStatus(status);
        reply.setContentType("application/json;charset=UTF-8");
        reply.setHeader("Cache-Control","no-store");
        reply.getWriter().write(status == 401 ? "{\"error\":\"请先登录\"}" : "{\"error\":\"请求未获授权\"}");
    }
}
