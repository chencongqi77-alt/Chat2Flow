package org.javacam.config;

import java.util.Set;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.aopalliance.intercept.MethodInterceptor;
import org.slf4j.LoggerFactory;
import org.springframework.aop.support.DefaultPointcutAdvisor;
import org.springframework.aop.support.annotation.AnnotationMatchingPointcut;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Role;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.HandlerMapping;

@Mapper
interface OperationAuditMapper {
    @Insert("INSERT INTO operation_audit(actor,method,route,status) VALUES(#{actor},#{method},#{route},#{status})")
    void record(@Param("actor") String actor, @Param("method") String method,
                @Param("route") String route, @Param("status") int status);
}

/** Audit MVC mutations through Spring AOP. Persist the route template and outcome without request contents. */
@Configuration(proxyBeanMethods=false)
class OperationAudit {
    @Bean
    @Role(BeanDefinition.ROLE_INFRASTRUCTURE)
    static DefaultPointcutAdvisor auditMvcWrites(ObjectProvider<OperationAuditMapper> mapper) {
        MethodInterceptor advice = invocation -> {
            if (!(RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes servlet))
                return invocation.proceed();
            var request = servlet.getRequest();
            if (!Set.of("POST","PUT","PATCH","DELETE").contains(request.getMethod()))
                return invocation.proceed();
            int status = 500;
            try {
                Object result = invocation.proceed();
                var declared = AnnotatedElementUtils.findMergedAnnotation(invocation.getMethod(), ResponseStatus.class);
                if (result instanceof ResponseEntity<?> entity) status = entity.getStatusCode().value();
                else if (declared != null) status = declared.code().value();
                else status = servlet.getResponse() == null ? 200 : servlet.getResponse().getStatus();
                return result;
            } catch (ResponseStatusException e) {
                status = e.getStatusCode().value();
                throw e;
            } finally {
                String route = String.valueOf(request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE));
                var principal = request.getUserPrincipal();
                try {
                    mapper.getObject().record(principal == null ? "anonymous" : principal.getName(),
                                             request.getMethod(),route,status);
                } catch (RuntimeException e) {
                    LoggerFactory.getLogger(OperationAudit.class).warn("操作审计写入失败，路径 {}，状态 {}", route,status,e);
                }
            }
        };
        return new DefaultPointcutAdvisor(new AnnotationMatchingPointcut(RestController.class,true),advice);
    }
}
