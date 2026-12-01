package org.javacam;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;

@Configuration
class SecurityConfiguration {
    @Bean PasswordEncoder passwordEncoder() { return new BCryptPasswordEncoder(); }

    @Bean UserDetailsService accounts(AccountMapper mapper) {
        return name -> {
            String hash = mapper.passwordHash(name);
            if (hash == null) throw new UsernameNotFoundException("账号或密码错误");
            return User.withUsername(name).password(hash).roles("READER").build();
        };
    }

    @Bean
    SecurityFilterChain apiSecurity(HttpSecurity http) throws Exception {
        return http
                .csrf(csrf -> csrf.ignoringRequestMatchers("/api/jobs", "/api/jobs/*/retry", "/api/jobs/*/summary", "/api/papers/read"))
                .authorizeHttpRequests(auth -> auth
                        .dispatcherTypeMatchers(jakarta.servlet.DispatcherType.ERROR).permitAll()
                        .requestMatchers("/api/reading-records/**").authenticated()
                        .requestMatchers(HttpMethod.POST,"/api/jobs/*/figures/*/analysis").authenticated()
                        .requestMatchers(HttpMethod.GET, "/api/session","/api/status", "/api/sample.pdf", "/api/jobs", "/api/jobs/**",
                                "/api/taxonomy","/api/topics/*/surveys","/api/surveys","/api/surveys/detail","/api/search","/api/references","/api/references/groups","/api/references/cited-by").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/session/register","/api/session/login","/api/papers/read", "/api/jobs", "/api/jobs/*/retry",
                                "/api/jobs/*/summary", "/api/jobs/*/questions", "/api/jobs/*/translation",
                                "/api/jobs/*/survey-map").permitAll()
                        .anyRequest().denyAll())
                .formLogin(form -> form.loginProcessingUrl("/api/session/login")
                        .successHandler((req,res,auth) -> res.setStatus(204))
                        .failureHandler((req,res,err) -> res.setStatus(401)))
                .logout(logout -> logout.logoutUrl("/api/session/logout").logoutSuccessHandler((req,res,auth) -> res.setStatus(204)))
                .requestCache(cache -> cache.disable())
                .exceptionHandling(errors -> errors.authenticationEntryPoint((req,res,err) ->
                        res.setStatus(req.getRequestURI().startsWith("/api/reading-records/") ||
                                req.getRequestURI().endsWith("/analysis") ? 401 : 403)))
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.IF_REQUIRED))
                .build();
    }
}
